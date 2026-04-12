const DEFAULT_DEVICES = [
  {
    name: 'Desktop', width: 1920, height: 1080, deviceScaleFactor: 1,
    mobile: false, userAgent: '',
  },
  {
    name: 'Tablet', width: 768, height: 1024, deviceScaleFactor: 2,
    mobile: true,
    userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  },
  {
    name: 'Mobile', width: 375, height: 812, deviceScaleFactor: 3,
    mobile: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  },
];

async function getDevices() {
  const { customDevices } = await chrome.storage.local.get('customDevices');
  return customDevices && customDevices.length > 0 ? customDevices : DEFAULT_DEVICES;
}

// --- Capture state + per-capture data store ---

let captureState = {
  status: 'idle',
  progress: { current: 0, total: 0, deviceName: '' },
  error: null,
};

const captureStore = {}; // { captureId: { results, meta } }

function resetState() {
  captureState = {
    status: 'idle',
    progress: { current: 0, total: 0, deviceName: '' },
    error: null,
  };
  chrome.action.setBadgeText({ text: '' });
}

function updateBadge(text) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color: '#4fc3f7' });
}

// --- Page scripts ---

function disableStickyAndLazyScript() {
  return `(function() {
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
  })();`;
}

function restoreStickyScript() {
  return `(function() {
    document.querySelectorAll('[data-ms-original-position]').forEach(el => {
      el.style.position = el.dataset.msOriginalPosition;
      delete el.dataset.msOriginalPosition;
    });
  })();`;
}

// --- Debugger helpers ---

async function sendCommand(tabId, method, params = {}) {
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

function updateProgress(current, total, deviceName) {
  updateBadge(`${current}/${total}`);
}

function injectProgressBar(current, total, deviceName) {
  const pct = Math.round(current / total * 100);
  return `(function() {
    let c = document.getElementById('__ms_progress');
    if (!c) {
      c = document.createElement('div');
      c.id = '__ms_progress';
      c.style.cssText = 'position:fixed;top:0;left:0;width:100%;z-index:2147483647;font-family:system-ui,sans-serif;pointer-events:none;';
      c.innerHTML = '<div style="background:#1a1a1a;padding:6px 16px;display:flex;align-items:center;gap:10px;border-bottom:1px solid #333;">'
        + '<div style="color:#4fc3f7;font-weight:700;font-size:12px;">MultiShot</div>'
        + '<div style="flex:1;height:3px;background:#333;border-radius:2px;overflow:hidden;">'
        +   '<div id="__ms_fill" style="height:100%;background:#4fc3f7;border-radius:2px;transition:width 0.4s ease;width:0%;"></div>'
        + '</div>'
        + '<div id="__ms_label" style="color:#999;font-size:11px;white-space:nowrap;min-width:100px;text-align:right;"></div>'
        + '</div>';
      document.documentElement.appendChild(c);
    }
    const fill = document.getElementById('__ms_fill');
    const label = document.getElementById('__ms_label');
    if (fill) fill.style.width = '${pct}%';
    if (label) label.textContent = 'Capturing ${deviceName}... ${current}/${total}';
  })();`;
}

function removeProgressBar() {
  return `(function() {
    const c = document.getElementById('__ms_progress');
    if (c) c.remove();
  })();`;
}

async function waitForPageStable(tabId) {
  await sendCommand(tabId, 'Page.enable');
  await sendCommand(tabId, 'Network.enable');

  await new Promise(resolve => {
    let pageLoaded = false;
    let pendingRequests = 0;
    let idleTimer = null;
    let minWaitDone = false;
    let resolved = false;

    const finish = () => {
      if (resolved) return;
      resolved = true;
      chrome.debugger.onEvent.removeListener(handler);
      clearTimeout(idleTimer);
      clearTimeout(fallback);
      resolve();
    };

    const trySettle = () => {
      if (!pageLoaded || !minWaitDone) return;
      clearTimeout(idleTimer);
      if (pendingRequests <= 0) {
        idleTimer = setTimeout(finish, 500);
      }
    };

    const handler = (source, method) => {
      if (source.tabId !== tabId) return;
      if (method === 'Page.loadEventFired') {
        pageLoaded = true;
        // Wait at least 800ms after load before accepting idle.
        // SPAs need time to initialize and start fetching content.
        setTimeout(() => {
          minWaitDone = true;
          trySettle();
        }, 800);
      } else if (method === 'Network.requestWillBeSent') {
        pendingRequests++;
        clearTimeout(idleTimer);
      } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
        pendingRequests = Math.max(0, pendingRequests - 1);
        trySettle();
      }
    };

    chrome.debugger.onEvent.addListener(handler);
    const fallback = setTimeout(finish, 10000);
  });

  try { await sendCommand(tabId, 'Page.disable'); } catch {}
  try { await sendCommand(tabId, 'Network.disable'); } catch {}

  // Wait for DOM height to stabilize
  let lastHeight = -1;
  let stableCount = 0;
  for (let i = 0; i < 10; i++) {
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
    await new Promise(r => setTimeout(r, 200));
  }
}

// --- Main capture ---

async function captureAllDevices(tabId, fullPage, enabledDeviceNames) {
  const captureId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  captureState.status = 'capturing';
  captureState.error = null;

  let targetUrl = '';
  let targetTitle = '';
  try {
    const tab = await chrome.tabs.get(tabId);
    targetUrl = tab.url;
    targetTitle = tab.title || '';
  } catch {}

  const allDevices = await getDevices();
  const devices = enabledDeviceNames
    ? allDevices.filter(d => enabledDeviceNames.includes(d.name))
    : allDevices;

  if (devices.length === 0) {
    captureState.status = 'error';
    captureState.error = 'キャプチャするデバイスが選択されていません';
    updateBadge('!');
    return null;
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
    return null;
  }

  const onDetach = (source) => {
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

  const results = [];

  for (let i = 0; i < devices.length; i++) {
    const device = devices[i];
    captureState.progress.current = i + 1;
    captureState.progress.deviceName = device.name;

    try {
      const scaleFactor = fullPage ? 1 : (device.deviceScaleFactor || 1);
      const isMobile = device.mobile !== undefined ? device.mobile : device.width < 768;

      // Set viewport + screen size + mobile flag
      await sendCommand(tabId, 'Emulation.setDeviceMetricsOverride', {
        width: device.width,
        height: device.height,
        deviceScaleFactor: scaleFactor,
        mobile: isMobile,
        screenWidth: device.width,
        screenHeight: device.height,
        screenOrientation: device.width > device.height
          ? { angle: 0, type: 'landscapePrimary' }
          : { angle: 0, type: 'portraitPrimary' },
      });

      // Set User-Agent so the server returns mobile/tablet HTML
      if (device.userAgent) {
        await sendCommand(tabId, 'Emulation.setUserAgentOverride', {
          userAgent: device.userAgent,
        });
      } else {
        // Reset to default UA for desktop
        await sendCommand(tabId, 'Emulation.setUserAgentOverride', {
          userAgent: navigator.userAgent || '',
        });
      }

      // Reload so the page fetches the correct version for this device
      await sendCommand(tabId, 'Page.reload', { ignoreCache: false });
      updateProgress(i + 1, devices.length, device.name);
      await waitForPageStable(tabId);

      // Show progress overlay on the loaded page
      try {
        await sendCommand(tabId, 'Runtime.evaluate', {
          expression: injectProgressBar(i + 1, devices.length, device.name),
        });
      } catch {}

      // Only disable sticky/lazy in full-page mode.
      if (fullPage) {
        await sendCommand(tabId, 'Runtime.evaluate', {
          expression: disableStickyAndLazyScript(),
          awaitPromise: true,
        });
        await new Promise(r => setTimeout(r, 200));
      }

      // Remove progress bar before capture
      try {
        await sendCommand(tabId, 'Runtime.evaluate', {
          expression: removeProgressBar(),
        });
      } catch {}
      await new Promise(r => setTimeout(r, 50));

      const screenshot = await sendCommand(tabId, 'Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: fullPage,
      });

      if (fullPage) {
        await sendCommand(tabId, 'Runtime.evaluate', {
          expression: restoreStickyScript(),
        });
      }

      results.push({
        name: device.name,
        width: device.width,
        height: device.height,
        scaleFactor: scaleFactor,
        dataUrl: `data:image/png;base64,${screenshot.data}`,
      });
    } catch (e) {
      results.push({
        name: device.name,
        width: device.width,
        height: device.height,
        scaleFactor: device.deviceScaleFactor || 1,
        dataUrl: null,
        error: e.message,
      });
    }
  }

  // Restore original state
  try { await sendCommand(tabId, 'Emulation.clearDeviceMetricsOverride'); } catch {}
  try { await sendCommand(tabId, 'Emulation.setUserAgentOverride', { userAgent: '' }); } catch {}
  try { await chrome.debugger.detach({ tabId }); } catch {}
  chrome.debugger.onDetach.removeListener(onDetach);

  // Reload to fix any layout damage
  try { await chrome.tabs.reload(tabId); } catch {}

  // Store results by ID
  captureStore[captureId] = {
    results,
    meta: {
      url: targetUrl,
      title: targetTitle,
      timestamp: new Date().toISOString(),
      fullPage,
    },
  };

  if (results.some(r => r.dataUrl)) {
    captureState.status = 'done';
    updateBadge('✓');
  } else {
    captureState.status = 'error';
    captureState.error = '全デバイスのキャプチャに失敗しました';
    updateBadge('!');
  }

  return captureId;
}

// --- Viewer (always new tab) ---

async function openViewer(captureId) {
  const viewerUrl = chrome.runtime.getURL('viewer/viewer.html') + '#' + captureId;
  await chrome.tabs.create({ url: viewerUrl });
}

// --- Message handler ---

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'startCapture') {
    const { tabId, fullPage, enabledDevices } = msg;
    captureAllDevices(tabId, fullPage, enabledDevices).then(captureId => {
      if (captureId) openViewer(captureId);
    });
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'getState') {
    sendResponse(captureState);
    return true;
  }

  if (msg.type === 'viewerReady') {
    const data = captureStore[msg.captureId];
    if (data) {
      sendResponse(data);
    } else {
      sendResponse({ results: [], meta: {} });
    }
    return true;
  }

  if (msg.type === 'openViewer') {
    // Find the latest capture
    const ids = Object.keys(captureStore);
    if (ids.length > 0) {
      openViewer(ids[ids.length - 1]);
    }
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
