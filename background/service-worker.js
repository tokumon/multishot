const DEFAULT_DEVICES = [
  { name: 'Desktop', width: 1920, height: 1080, deviceScaleFactor: 1 },
  { name: 'Tablet', width: 768, height: 1024, deviceScaleFactor: 2 },
  { name: 'Mobile', width: 375, height: 812, deviceScaleFactor: 3 },
];

async function getDevices() {
  const { customDevices } = await chrome.storage.local.get('customDevices');
  return customDevices && customDevices.length > 0 ? customDevices : DEFAULT_DEVICES;
}

let captureState = {
  status: 'idle', // idle | capturing | done | error
  progress: { current: 0, total: 0, deviceName: '' },
  results: [], // [{name, width, height, dataUrl}]
  error: null,
  targetUrl: '',
  timestamp: '',
  fullPage: false,
};

function resetState() {
  captureState = {
    status: 'idle',
    progress: { current: 0, total: 0, deviceName: '' },
    results: [],
    error: null,
    targetUrl: '',
    timestamp: '',
    fullPage: false,
  };
  chrome.action.setBadgeText({ text: '' });
}

function updateBadge(text) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color: '#4fc3f7' });
}

function disableStickyAndLazyScript() {
  return `
    (function() {
      document.querySelectorAll('*').forEach(el => {
        const style = getComputedStyle(el);
        if (style.position === 'fixed' || style.position === 'sticky') {
          el.dataset.msOriginalPosition = style.position;
          el.style.position = 'relative';
        }
      });

      document.querySelectorAll('img[loading="lazy"]').forEach(img => {
        img.loading = 'eager';
      });

      const images = Array.from(document.images);
      const unloaded = images.filter(img => !img.complete);
      if (unloaded.length === 0) return Promise.resolve();

      return new Promise(resolve => {
        let remaining = unloaded.length;
        const onDone = () => { if (--remaining <= 0) resolve(); };
        unloaded.forEach(img => {
          img.addEventListener('load', onDone, { once: true });
          img.addEventListener('error', onDone, { once: true });
        });
        setTimeout(resolve, 5000);
      });
    })();
  `;
}

function restoreStickyScript() {
  return `
    (function() {
      document.querySelectorAll('[data-ms-original-position]').forEach(el => {
        el.style.position = el.dataset.msOriginalPosition;
        delete el.dataset.msOriginalPosition;
      });
    })();
  `;
}

async function sendCommand(tabId, method, params = {}) {
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

// Wait for page to stabilize after viewport change.
// 1. Wait for network idle (no pending requests for 500ms)
// 2. Wait for DOM dimensions to stop changing
// 3. Fallback timeout of 5 seconds
async function waitForPageStable(tabId) {
  await sendCommand(tabId, 'Network.enable');

  const settled = await new Promise(resolve => {
    let pendingRequests = 0;
    let idleTimer = null;
    let resolved = false;

    const finish = () => {
      if (resolved) return;
      resolved = true;
      chrome.debugger.onEvent.removeListener(handler);
      clearTimeout(idleTimer);
      clearTimeout(fallback);
      resolve();
    };

    const resetIdle = () => {
      clearTimeout(idleTimer);
      if (pendingRequests <= 0) {
        idleTimer = setTimeout(finish, 500);
      }
    };

    const handler = (source, method) => {
      if (source.tabId !== tabId) return;
      if (method === 'Network.requestWillBeSent') {
        pendingRequests++;
        clearTimeout(idleTimer);
      } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
        pendingRequests = Math.max(0, pendingRequests - 1);
        resetIdle();
      }
    };

    chrome.debugger.onEvent.addListener(handler);

    // Start idle timer immediately (some viewport changes don't trigger network)
    resetIdle();

    // Fallback: max 5 seconds
    const fallback = setTimeout(finish, 5000);
  });

  try {
    await sendCommand(tabId, 'Network.disable');
  } catch {}

  // Additional: wait for layout to stabilize by checking document height
  // Poll until document height is stable for 200ms
  let lastHeight = -1;
  let stableCount = 0;
  for (let i = 0; i < 15; i++) {
    try {
      const result = await sendCommand(tabId, 'Runtime.evaluate', {
        expression: 'document.documentElement.scrollHeight',
        returnByValue: true,
      });
      const height = result.result.value;
      if (height === lastHeight) {
        stableCount++;
        if (stableCount >= 2) break;
      } else {
        stableCount = 0;
        lastHeight = height;
      }
    } catch { break; }
    await new Promise(r => setTimeout(r, 150));
  }
}

async function captureAllDevices(tabId, fullPage, enabledDeviceNames) {
  captureState.status = 'capturing';
  captureState.fullPage = fullPage;
  captureState.results = [];
  captureState.error = null;
  captureState.timestamp = new Date().toISOString();

  try {
    const tab = await chrome.tabs.get(tabId);
    captureState.targetUrl = tab.url;
  } catch {
    captureState.targetUrl = '';
  }

  const allDevices = await getDevices();
  const devices = enabledDeviceNames
    ? allDevices.filter(d => enabledDeviceNames.includes(d.name))
    : allDevices;

  if (devices.length === 0) {
    captureState.status = 'error';
    captureState.error = 'キャプチャするデバイスが選択されていません';
    updateBadge('!');
    return;
  }

  captureState.progress.total = devices.length;

  updateBadge('...');

  try {
    await chrome.debugger.attach({ tabId }, '1.3');
  } catch (e) {
    captureState.status = 'error';
    captureState.error = e.message.includes('Another debugger')
      ? 'DevToolsを閉じてからもう一度お試しください'
      : `デバッガー接続エラー: ${e.message}`;
    updateBadge('!');
    return;
  }

  const onDetach = (source, reason) => {
    if (source.tabId === tabId) {
      chrome.debugger.onDetach.removeListener(onDetach);
      if (captureState.status === 'capturing') {
        captureState.status = 'error';
        captureState.error = 'キャプチャ中にタブが閉じられました';
        updateBadge('!');
      }
    }
  };
  chrome.debugger.onDetach.addListener(onDetach);

  for (let i = 0; i < devices.length; i++) {
    const device = devices[i];
    captureState.progress.current = i + 1;
    captureState.progress.deviceName = device.name;

    try {
      const scaleFactor = fullPage ? 1 : device.deviceScaleFactor;

      await sendCommand(tabId, 'Emulation.setDeviceMetricsOverride', {
        width: device.width,
        height: device.height,
        deviceScaleFactor: scaleFactor,
        mobile: device.width < 768,
      });

      // Wait for network idle + DOM height stable
      await waitForPageStable(tabId);

      await sendCommand(tabId, 'Runtime.evaluate', {
        expression: disableStickyAndLazyScript(),
        awaitPromise: true,
      });

      // Brief wait for sticky/lazy changes to apply
      await new Promise(r => setTimeout(r, 200));

      const screenshot = await sendCommand(tabId, 'Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: fullPage,
      });

      await sendCommand(tabId, 'Runtime.evaluate', {
        expression: restoreStickyScript(),
      });

      captureState.results.push({
        name: device.name,
        width: device.width,
        height: device.height,
        scaleFactor: scaleFactor,
        dataUrl: `data:image/png;base64,${screenshot.data}`,
      });
    } catch (e) {
      captureState.results.push({
        name: device.name,
        width: device.width,
        height: device.height,
        scaleFactor: device.deviceScaleFactor,
        dataUrl: null,
        error: e.message,
      });
    }
  }

  try {
    await sendCommand(tabId, 'Emulation.clearDeviceMetricsOverride');
  } catch {}

  try {
    await chrome.debugger.detach({ tabId });
  } catch {}

  chrome.debugger.onDetach.removeListener(onDetach);

  // Reload the tab to fix layout broken by viewport emulation.
  // Resize events during capture can leave JS/CSS state inconsistent.
  try {
    await chrome.tabs.reload(tabId);
  } catch {}

  if (captureState.results.some(r => r.dataUrl)) {
    captureState.status = 'done';
    updateBadge('✓');
  } else {
    captureState.status = 'error';
    captureState.error = '全デバイスのキャプチャに失敗しました';
    updateBadge('!');
  }
}

let viewerTabId = null;

async function openViewer() {
  const viewerUrl = chrome.runtime.getURL('viewer/viewer.html');
  if (viewerTabId) {
    try {
      const tab = await chrome.tabs.get(viewerTabId);
      if (tab.url === viewerUrl) {
        await chrome.tabs.reload(viewerTabId);
      } else {
        await chrome.tabs.update(viewerTabId, { url: viewerUrl });
      }
      await chrome.tabs.update(viewerTabId, { active: true });
      return;
    } catch {
      viewerTabId = null;
    }
  }
  const tab = await chrome.tabs.create({ url: viewerUrl });
  viewerTabId = tab.id;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'startCapture') {
    const { tabId, fullPage, enabledDevices } = msg;
    captureAllDevices(tabId, fullPage, enabledDevices).then(() => {
      openViewer();
    });
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'getState') {
    sendResponse(captureState);
    return true;
  }

  if (msg.type === 'viewerReady') {
    const results = captureState.results;
    const meta = {
      url: captureState.targetUrl,
      timestamp: captureState.timestamp,
      fullPage: captureState.fullPage,
    };
    sendResponse({ results, meta });
    return true;
  }

  if (msg.type === 'openViewer') {
    openViewer();
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'resetState') {
    resetState();
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'getDevices') {
    getDevices().then(devices => sendResponse({ devices, defaults: DEFAULT_DEVICES }));
    return true;
  }

  if (msg.type === 'saveDevices') {
    chrome.storage.local.set({ customDevices: msg.devices }).then(() => {
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'resetDevices') {
    chrome.storage.local.remove('customDevices').then(() => {
      sendResponse({ ok: true, devices: DEFAULT_DEVICES });
    });
    return true;
  }
});
