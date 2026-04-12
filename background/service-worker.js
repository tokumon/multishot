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

function injectProgressBar(current, total, deviceName, siteName) {
  return `(function() {
    if (document.getElementById('__ms_style')) return;
    var s = document.createElement('style');
    s.id = '__ms_style';
    s.textContent = \`
      @keyframes __ms_border {
        0% { border-color: rgba(79,195,247,0.2); }
        50% { border-color: rgba(79,195,247,0.6); }
        100% { border-color: rgba(79,195,247,0.2); }
      }
      @keyframes __ms_dot {
        0%, 20% { opacity: 0.2; }
        50% { opacity: 1; }
        80%, 100% { opacity: 0.2; }
      }
    \`;
    document.head.appendChild(s);

    var c = document.createElement('div');
    c.id = '__ms_progress';
    c.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;';
    c.innerHTML =
      '<div style="background:#111;border:1.5px solid rgba(79,195,247,0.3);border-radius:20px;padding:6px 14px;display:flex;align-items:center;gap:8px;font-family:system-ui,sans-serif;white-space:nowrap;animation:__ms_border 1.5s ease-in-out infinite;">'
      + '<div style="color:#4fc3f7;font-weight:700;font-size:11px;">MultiShot</div>'
      + '<div style="color:#555;font-size:11px;">|</div>'
      + '<div style="color:#ccc;font-size:11px;">${deviceName}</div>'
      + '<div style="display:flex;gap:3px;align-items:center;">'
      +   '<span style="width:4px;height:4px;border-radius:50%;background:#4fc3f7;animation:__ms_dot 1s ease-in-out infinite;animation-delay:0s;"></span>'
      +   '<span style="width:4px;height:4px;border-radius:50%;background:#4fc3f7;animation:__ms_dot 1s ease-in-out infinite;animation-delay:0.2s;"></span>'
      +   '<span style="width:4px;height:4px;border-radius:50%;background:#4fc3f7;animation:__ms_dot 1s ease-in-out infinite;animation-delay:0.4s;"></span>'
      + '</div>'
      + '<div style="color:#666;font-size:10px;">${current}/${total}</div>'
      + '</div>'
      + '<div style="text-align:center;margin-top:4px;">'
      + '<div style="display:inline-block;background:#111;border-radius:10px;padding:2px 10px;font-family:system-ui,sans-serif;font-size:9px;color:#555;">'
      + '${siteName ? siteName + " をキャプチャ中 · " : ""}このタブは操作しないでください'
      + '</div></div>';
    document.documentElement.appendChild(c);
  })();`;
}

function removeProgressBar() {
  return `(function() {
    var c = document.getElementById('__ms_progress');
    var s = document.getElementById('__ms_style');
    if (c) c.remove();
    if (s) s.remove();
  })();`;
}

async function waitForPageStable(tabId, progressInfo) {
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
        // Inject progress bar as soon as DOM is ready
        if (progressInfo) {
          sendCommand(tabId, 'Runtime.evaluate', {
            expression: injectProgressBar(progressInfo.current, progressInfo.total, progressInfo.deviceName, progressInfo.siteName || ''),
          }).catch(() => {});
        }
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

  // Enable Page/Network events once for the entire capture session
  try {
    await sendCommand(tabId, 'Page.enable');
    await sendCommand(tabId, 'Network.enable');
  } catch {}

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
      let siteName = '';
      try { siteName = new URL(targetUrl).hostname; } catch {}
      await waitForPageStable(tabId, {
        current: i + 1, total: devices.length, deviceName: device.name, siteName,
      });

      // Only disable sticky/lazy in full-page mode.
      if (fullPage) {
        await sendCommand(tabId, 'Runtime.evaluate', {
          expression: disableStickyAndLazyScript(),
          awaitPromise: true,
        });
      }

      // Remove progress bar + brief settle before capture
      try {
        await sendCommand(tabId, 'Runtime.evaluate', { expression: removeProgressBar() });
      } catch {}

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
  try { await sendCommand(tabId, 'Page.disable'); } catch {}
  try { await sendCommand(tabId, 'Network.disable'); } catch {}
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
