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

// --- Session index: groups multiple captureStore entries per capture run ---
// See docs/superpowers/specs/2026-04-13-gallery-viewer-design.md
const captureSessions = {};

function generateSessionId() {
  return 's_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

// Create an in-memory session for a set of target tabs. `tabInfos` is an array of
// { tabId, url, title, favicon } objects. `meta` is { enabledDevices, fullPage }.
function createSession(tabInfos, meta) {
  const sessionId = generateSessionId();
  captureSessions[sessionId] = {
    createdAt: new Date().toISOString(),
    status: 'capturing',
    viewerTabId: null, // set by openSessionViewer once the viewer tab is created
    tabs: tabInfos.map((info, i) => ({
      tabIndex: i,
      tabId: info.tabId,
      url: info.url || '',
      title: info.title || '',
      favicon: info.favicon || '',
      status: 'pending',
      captureId: null,
      error: null,
    })),
    meta: {
      enabledDevices: meta.enabledDevices || [],
      fullPage: !!meta.fullPage,
    },
  };
  return sessionId;
}

// Patch one tab entry inside a session and broadcast the change to any
// listening viewer. `patch` fields are shallow-merged over the existing tab.
function updateSessionTab(sessionId, tabIndex, patch) {
  const session = captureSessions[sessionId];
  if (!session) return;
  const tab = session.tabs[tabIndex];
  if (!tab) return;
  Object.assign(tab, patch);
  broadcastSessionUpdate(sessionId, tabIndex, patch);
}

// Send a sessionUpdate to all extension contexts. The viewer filters by sessionId.
function broadcastSessionUpdate(sessionId, tabIndex, patch) {
  try {
    chrome.runtime.sendMessage({
      type: 'sessionUpdate',
      sessionId,
      tabIndex,
      patch,
    }).catch(() => { /* no listener is fine */ });
  } catch { /* ignore */ }
}

// Mark the session overall as 'done' once every tab has a terminal status.
// Call this AFTER the final updateSessionTab that sets a terminal status —
// otherwise the session will silently stay in 'capturing' forever.
function finalizeSession(sessionId) {
  const session = captureSessions[sessionId];
  if (!session) return;
  const allTerminal = session.tabs.every(t => t.status === 'done' || t.status === 'error');
  if (allTerminal) {
    session.status = 'done';
    try {
      chrome.runtime.sendMessage({ type: 'sessionStatus', sessionId, status: 'done' })
        .catch(() => { /* no listener is fine */ });
    } catch {}
  }
}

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

// Pre-scroll the page to trigger IntersectionObserver-based lazy loading,
// then scroll back to top. Awaits all in-flight images.
// Returns a Promise so the debugger's awaitPromise:true can wait for it.
function preScrollScript() {
  return `(async function() {
    const html = document.documentElement;
    const body = document.body;
    const getHeight = () => Math.max(html.scrollHeight, body ? body.scrollHeight : 0);
    const origScroll = html.style.scrollBehavior;
    html.style.scrollBehavior = 'auto';
    const origY = window.scrollY;

    const viewportH = window.innerHeight;
    let y = 0;
    let steps = 0;
    // Scroll through the page, with short waits between steps
    while (steps < 40) {
      y += viewportH * 0.9;
      const h = getHeight();
      if (y >= h) {
        window.scrollTo(0, h);
        await new Promise(r => setTimeout(r, 150));
        const newH = getHeight();
        if (newH > h + 20) continue; // page grew
        break;
      }
      window.scrollTo(0, y);
      await new Promise(r => setTimeout(r, 80));
      steps++;
    }

    // Wait briefly for pending images (max 1s)
    const pending = Array.from(document.images).filter(img => !img.complete);
    if (pending.length > 0) {
      await Promise.race([
        Promise.all(pending.map(img => new Promise(r => {
          img.addEventListener('load', r, { once: true });
          img.addEventListener('error', r, { once: true });
        }))),
        new Promise(r => setTimeout(r, 1000)),
      ]);
    }

    // Restore scroll
    window.scrollTo(0, 0);
    html.style.scrollBehavior = origScroll;
    window.__ms_origScrollY = origY;
  })();`;
}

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

function injectProgressBar(current, total, deviceName, siteName, step, elapsedSec) {
  const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
  const ss = String(elapsedSec % 60).padStart(2, '0');
  const timeStr = mm + ':' + ss;
  return `(function() {
    let c = document.getElementById('__ms_progress');
    if (!c) {
      if (!document.getElementById('__ms_style')) {
        var s = document.createElement('style');
        s.id = '__ms_style';
        s.textContent = '@keyframes __ms_border{0%,100%{border-color:rgba(79,195,247,0.2)}50%{border-color:rgba(79,195,247,0.6)}}@keyframes __ms_dot{0%,20%{opacity:0.2}50%{opacity:1}80%,100%{opacity:0.2}}';
        document.head.appendChild(s);
      }
      c = document.createElement('div');
      c.id = '__ms_progress';
      c.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;';
      c.innerHTML =
        '<div style="background:#111;border:1.5px solid rgba(79,195,247,0.3);border-radius:20px;padding:6px 14px;display:flex;align-items:center;gap:8px;font-family:system-ui,sans-serif;white-space:nowrap;animation:__ms_border 1.5s ease-in-out infinite;">'
        + '<div style="color:#4fc3f7;font-weight:700;font-size:11px;">MultiShot</div>'
        + '<div style="color:#555;font-size:11px;">|</div>'
        + '<div id="__ms_name" style="color:#ccc;font-size:11px;"></div>'
        + '<div style="display:flex;gap:3px;align-items:center;">'
        +   '<span style="width:4px;height:4px;border-radius:50%;background:#4fc3f7;animation:__ms_dot 1s ease-in-out infinite;animation-delay:0s;"></span>'
        +   '<span style="width:4px;height:4px;border-radius:50%;background:#4fc3f7;animation:__ms_dot 1s ease-in-out infinite;animation-delay:0.2s;"></span>'
        +   '<span style="width:4px;height:4px;border-radius:50%;background:#4fc3f7;animation:__ms_dot 1s ease-in-out infinite;animation-delay:0.4s;"></span>'
        + '</div>'
        + '<div id="__ms_count" style="color:#666;font-size:10px;"></div>'
        + '<div style="color:#555;font-size:10px;">|</div>'
        + '<div id="__ms_time" style="color:#4fc3f7;font-size:11px;font-family:\\'SF Mono\\',\\'Consolas\\',monospace;font-weight:600;"></div>'
        + '</div>'
        + '<div style="text-align:center;margin-top:4px;">'
        + '<div id="__ms_step" style="display:inline-block;background:#111;border-radius:10px;padding:2px 10px;font-family:system-ui,sans-serif;font-size:9px;color:#888;"></div>'
        + '</div>';
      document.documentElement.appendChild(c);
    }
    document.getElementById('__ms_name').textContent = ${JSON.stringify(deviceName)};
    document.getElementById('__ms_count').textContent = ${JSON.stringify(current + '/' + total)};
    document.getElementById('__ms_time').textContent = ${JSON.stringify(timeStr)};
    document.getElementById('__ms_step').textContent = ${JSON.stringify((siteName ? siteName + ' · ' : '') + step)};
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
    let dcFired = false;
    let pendingRequests = 0;
    let idleTimer = null;
    let minElapsed = false;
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
      if (!dcFired || !minElapsed) return;
      clearTimeout(idleTimer);
      // Allow up to 2 pending requests (ignore analytics/tracking tails)
      if (pendingRequests <= 2) {
        idleTimer = setTimeout(finish, 100);
      }
    };

    const handler = (source, method) => {
      if (source.tabId !== tabId) return;
      if (method === 'Page.domContentEventFired') {
        // DOMContentLoaded fired — HTML is parsed, layout is ready
        dcFired = true;
        if (progressInfo && progressInfo.render) {
          progressInfo.render('ページ読み込み中');
        }
        setTimeout(() => {
          minElapsed = true;
          trySettle();
        }, 150);
      } else if (method === 'Network.requestWillBeSent') {
        pendingRequests++;
      } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
        pendingRequests = Math.max(0, pendingRequests - 1);
        trySettle();
      }
    };

    chrome.debugger.onEvent.addListener(handler);
    // Hard cap at 3 seconds. If the page is still loading, too bad — capture it.
    const fallback = setTimeout(finish, 3000);
  });
}

// --- Main capture ---

async function captureAllDevices(tabId, fullPage, enabledDeviceNames, startTimeOverride, sessionContext) {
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

  let siteName = '';
  try { siteName = new URL(targetUrl).hostname; } catch {}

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

  try {
    await sendCommand(tabId, 'Page.enable');
    await sendCommand(tabId, 'Network.enable');
  } catch {}

  // --- Progress state ---
  const startTime = startTimeOverride || Date.now();
  const elapsed = () => Math.floor((Date.now() - startTime) / 1000);
  let currentDeviceIdx = 0;
  let currentStep = 'ページ読み込み中';
  let pulsePaused = false;

  const render = (stepOverride) => {
    if (pulsePaused) return;
    if (stepOverride) currentStep = stepOverride;
    const device = devices[currentDeviceIdx];
    // In-page pill injection (harmless on background tabs, kept as a fallback
    // for anyone calling captureAllDevices without a sessionContext).
    try {
      sendCommand(tabId, 'Runtime.evaluate', {
        expression: injectProgressBar(
          currentDeviceIdx + 1, devices.length,
          device.name, siteName, currentStep, elapsed(),
        ),
      }).catch(() => {});
    } catch {}
    // Broadcast to the viewer so its floating pill can mirror this state.
    if (sessionContext) {
      try {
        chrome.runtime.sendMessage({
          type: 'captureProgress',
          sessionId: sessionContext.sessionId,
          tabIndex: sessionContext.tabIndex,
          deviceIdx: currentDeviceIdx + 1,
          deviceCount: devices.length,
          deviceName: device.name,
          siteName,
          step: currentStep,
          elapsed: elapsed(),
        }).catch(() => {});
      } catch {}
    }
  };

  // Pulse the progress pill every 500ms so elapsed time ticks up
  const pulseTimer = setInterval(() => render(), 500);

  const results = [];

  try {
    for (let i = 0; i < devices.length; i++) {
      const device = devices[i];
      currentDeviceIdx = i;
      captureState.progress.current = i + 1;
      captureState.progress.deviceName = device.name;
      currentStep = 'ページ読み込み中';

      try {
        const scaleFactor = fullPage ? 1 : (device.deviceScaleFactor || 1);
        const isMobile = device.mobile !== undefined ? device.mobile : device.width < 768;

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

        const hasUaOverride = !!device.userAgent;
        if (hasUaOverride) {
          await sendCommand(tabId, 'Emulation.setUserAgentOverride', {
            userAgent: device.userAgent,
          });
        } else {
          await sendCommand(tabId, 'Emulation.setUserAgentOverride', {
            userAgent: navigator.userAgent || '',
          });
        }

        updateProgress(i + 1, devices.length, device.name);

        // Reload is needed when UA changes so UA-sensitive sites
        // (e.g. rakuten.co.jp) serve the mobile HTML. Desktop (no UA
        // override) skips reload for speed.
        if (hasUaOverride) {
          currentStep = 'モバイル版を読み込み中';
          render();
          await sendCommand(tabId, 'Page.reload', { ignoreCache: false });
          await waitForPageStable(tabId, {
            current: i + 1, total: devices.length, deviceName: device.name, siteName, render,
          });
        }

        if (fullPage) {
          // Trigger lazy-loaded images via pre-scroll (cheaper than reload)
          currentStep = 'コンテンツ読み込み中';
          render();
          await sendCommand(tabId, 'Runtime.evaluate', {
            expression: preScrollScript(),
            awaitPromise: true,
          });

          currentStep = 'スクリーンショット撮影中(フルページ)';
          render();

          await sendCommand(tabId, 'Runtime.evaluate', {
            expression: disableStickyAndLazyScript(),
            awaitPromise: true,
          });
        } else {
          currentStep = 'スクリーンショット撮影中';
          render();
          await new Promise(r => setTimeout(r, 200));
        }

        // Pause the pulse timer so it can't re-inject the pill
        // during the capture
        pulsePaused = true;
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

        // Resume pulse timer for the next device
        pulsePaused = false;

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
  } finally {
    clearInterval(pulseTimer);
    // Ensure the progress pill is removed even if a race condition
    // re-injected it after the last captureScreenshot
    try {
      await sendCommand(tabId, 'Runtime.evaluate', { expression: removeProgressBar() });
    } catch {}
  }

  // Restore original state
  try { await sendCommand(tabId, 'Page.disable'); } catch {}
  try { await sendCommand(tabId, 'Network.disable'); } catch {}
  try { await sendCommand(tabId, 'Emulation.clearDeviceMetricsOverride'); } catch {}
  try { await sendCommand(tabId, 'Emulation.setUserAgentOverride', { userAgent: '' }); } catch {}
  try { await chrome.debugger.detach({ tabId }); } catch {}
  chrome.debugger.onDetach.removeListener(onDetach);

  // Reload the tab only if we changed UA mid-capture (which caused Page.reload
  // to fetch mobile HTML). Otherwise the original page state is intact.
  const changedUa = devices.some(d => !!d.userAgent);
  if (changedUa) {
    try { await chrome.tabs.reload(tabId); } catch {}
  }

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

// Capture every tab in a session sequentially, broadcasting per-tab progress
// updates so the viewer can live-update its sidebar. Each successful tab
// stores its captureId on the session entry, failures stay as status: 'error'.
async function captureSessionTabs(sessionId, enabledDeviceNames) {
  const session = captureSessions[sessionId];
  if (!session) return;
  // Keep the global captureState flag in 'capturing' for the whole session so
  // the popup's polling doesn't prematurely re-enable its button between tabs.
  // captureAllDevices will flip it to 'done'/'error' on each tab; we re-assert
  // at the top of each iteration so the popup always sees a busy state until
  // the loop fully completes.
  captureState.status = 'capturing';
  const startTime = Date.now();
  const { fullPage } = session.meta;

  for (let i = 0; i < session.tabs.length; i++) {
    captureState.status = 'capturing';
    const tabEntry = session.tabs[i];
    updateSessionTab(sessionId, i, { status: 'capturing' });
    try {
      // Do NOT activate the target tab — the viewer stays focused during
      // the whole session. captureAllDevices uses the CDP debugger, which
      // works on background tabs.
      const captureId = await captureAllDevices(
        tabEntry.tabId, !!fullPage, enabledDeviceNames, startTime,
        { sessionId, tabIndex: i },
      );
      if (captureId) {
        updateSessionTab(sessionId, i, { status: 'done', captureId });
      } else {
        updateSessionTab(sessionId, i, {
          status: 'error',
          error: captureState.error || 'キャプチャに失敗しました',
        });
      }
    } catch (e) {
      updateSessionTab(sessionId, i, {
        status: 'error',
        error: e && e.message ? e.message : String(e),
      });
    }
    // Pill clear between tabs so the viewer doesn't show stale progress.
    try {
      chrome.runtime.sendMessage({
        type: 'captureProgress',
        sessionId,
        tabIndex: i,
        done: true,
      }).catch(() => {});
    } catch {}
  }

  finalizeSession(sessionId);
}

// Retry a single tab inside an existing session. Used by the viewer's
// per-tab retry button.
async function retrySessionTab(sessionId, tabIndex) {
  const session = captureSessions[sessionId];
  if (!session) return;
  const tabEntry = session.tabs[tabIndex];
  if (!tabEntry) return;

  // Snapshot BEFORE updateSessionTab, which mutates tabEntry in place via
  // Object.assign and would null captureId out from under us.
  const previousCaptureId = tabEntry.captureId;

  updateSessionTab(sessionId, tabIndex, {
    status: 'capturing', error: null, captureId: null,
  });

  // Drop the previous capture's stored images so memory doesn't leak
  // across repeated retries.
  if (previousCaptureId && captureStore[previousCaptureId]) {
    delete captureStore[previousCaptureId];
  }

  try {
    await chrome.tabs.get(tabEntry.tabId);
  } catch {
    updateSessionTab(sessionId, tabIndex, {
      status: 'error',
      error: 'タブが閉じられています',
    });
    finalizeSession(sessionId);
    return;
  }

  try {
    // Same reasoning as captureSessionTabs — keep the viewer focused.
    const startTime = Date.now();
    const captureId = await captureAllDevices(
      tabEntry.tabId, !!session.meta.fullPage, session.meta.enabledDevices, startTime,
      { sessionId, tabIndex },
    );
    if (captureId) {
      updateSessionTab(sessionId, tabIndex, { status: 'done', captureId });
    } else {
      updateSessionTab(sessionId, tabIndex, {
        status: 'error',
        error: captureState.error || 'キャプチャに失敗しました',
      });
    }
  } catch (e) {
    updateSessionTab(sessionId, tabIndex, {
      status: 'error',
      error: e && e.message ? e.message : String(e),
    });
  }

  try {
    chrome.runtime.sendMessage({
      type: 'captureProgress',
      sessionId,
      tabIndex,
      done: true,
    }).catch(() => {});
  } catch {}

  finalizeSession(sessionId);
}

// --- Viewer (always new tab, one tab per session) ---

async function openSessionViewer(sessionId) {
  const viewerUrl = chrome.runtime.getURL('viewer/viewer.html') + '#' + sessionId;
  const tab = await chrome.tabs.create({ url: viewerUrl });
  const session = captureSessions[sessionId];
  if (session) session.viewerTabId = tab.id;
  return tab.id;
}

// --- Message handler ---

// Resolve the tab list for a capture target.
// target === 'all'     → every non-chrome tab in the current window
// target === 'current' → just the active tab in the current window
async function collectTabInfos(target) {
  const isCapturable = (t) => t.url
    && !t.url.startsWith('chrome://')
    && !t.url.startsWith('chrome-extension://')
    && !t.url.includes('chromewebstore.google.com');

  if (target === 'all') {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    return tabs.filter(isCapturable).map(t => ({
      tabId: t.id,
      url: t.url,
      title: t.title || '',
      favicon: t.favIconUrl || '',
    }));
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !isCapturable(tab)) return [];
  return [{
    tabId: tab.id,
    url: tab.url,
    title: tab.title || '',
    favicon: tab.favIconUrl || '',
  }];
}

// --- Keyboard shortcut handler ---
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'capture-now') return;

  // Don't start a second capture while one is in progress
  if (captureState.status === 'capturing') return;

  // Read the user's last-used settings
  const { captureSettings, deviceEnabledState } = await chrome.storage.local.get([
    'captureSettings', 'deviceEnabledState',
  ]);
  const scope = captureSettings?.scope || 'visible';
  const target = captureSettings?.target || 'current';
  const fullPage = scope === 'full';

  const allDevices = await getDevices();
  const enabled = allDevices
    .filter(d => (deviceEnabledState || {})[d.name] !== false)
    .map(d => d.name);

  if (enabled.length === 0) return;

  const tabInfos = await collectTabInfos(target);
  if (tabInfos.length === 0) return;

  resetState();
  const sessionId = createSession(tabInfos, { enabledDevices: enabled, fullPage });
  await openSessionViewer(sessionId);
  captureSessionTabs(sessionId, enabled);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'startCapture') {
    const { tabId, fullPage, enabledDevices } = msg;
    if (captureState.status === 'capturing') {
      sendResponse({ ok: false, error: 'busy' });
      return true;
    }
    (async () => {
      let info = { tabId, url: '', title: '', favicon: '' };
      try {
        const t = await chrome.tabs.get(tabId);
        info = { tabId, url: t.url || '', title: t.title || '', favicon: t.favIconUrl || '' };
      } catch {}
      const sessionId = createSession([info], { enabledDevices, fullPage });
      await openSessionViewer(sessionId);
      captureSessionTabs(sessionId, enabledDevices);
    })().catch(e => console.error('startCapture failed:', e));
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'startCaptureAllTabs') {
    const { tabIds, enabledDevices, fullPage } = msg;
    if (captureState.status === 'capturing') {
      sendResponse({ ok: false, error: 'busy' });
      return true;
    }
    (async () => {
      const tabInfos = [];
      for (const tabId of tabIds) {
        try {
          const t = await chrome.tabs.get(tabId);
          tabInfos.push({
            tabId, url: t.url || '', title: t.title || '', favicon: t.favIconUrl || '',
          });
        } catch {}
      }
      if (tabInfos.length === 0) return;
      const sessionId = createSession(tabInfos, { enabledDevices, fullPage });
      await openSessionViewer(sessionId);
      captureSessionTabs(sessionId, enabledDevices);
    })().catch(e => console.error('startCaptureAllTabs failed:', e));
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'sessionInit') {
    const session = captureSessions[msg.sessionId];
    if (!session) {
      sendResponse({ ok: false, error: 'session_expired' });
      return true;
    }
    // Inline each tab's capture data so the viewer can render without
    // extra round-trips.
    const tabs = session.tabs.map(t => ({
      ...t,
      capture: t.captureId ? captureStore[t.captureId] || null : null,
    }));
    sendResponse({
      ok: true,
      session: {
        createdAt: session.createdAt,
        status: session.status,
        meta: session.meta,
        tabs,
      },
    });
    return true;
  }

  if (msg.type === 'retryTab') {
    const { sessionId, tabIndex } = msg;
    retrySessionTab(sessionId, tabIndex);
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'getCapture') {
    const data = captureStore[msg.captureId];
    sendResponse(data || null);
    return true;
  }

  if (msg.type === 'getState') {
    sendResponse(captureState);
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

// Clean up a session + its underlying captureStore entries when the
// viewer tab that owns it is closed. Accepted limitation: SW hibernation
// loses captureSessions entirely, which is the same trade-off as the
// existing captureStore.
chrome.tabs.onRemoved.addListener((tabId) => {
  for (const [sessionId, session] of Object.entries(captureSessions)) {
    if (session.viewerTabId !== tabId) continue;
    for (const t of session.tabs) {
      if (t.captureId && captureStore[t.captureId]) {
        delete captureStore[t.captureId];
      }
    }
    delete captureSessions[sessionId];
    break;
  }
});
