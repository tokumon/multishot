# Gallery Viewer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the current "1 capture = 1 viewer tab" behavior with a unified gallery viewer that groups all tabs of a single capture run into one viewer, live-updates as each tab finishes, supports per-tab retry, and offers a session-wide ZIP download.

**Architecture:** A new `captureSessions` map in the background indexes multiple `captureStore[captureId]` entries under a single `sessionId`. The viewer opens immediately with `#<sessionId>`, renders a sidebar of skeleton rows for every target tab, and live-updates via `chrome.runtime.sendMessage({type:'sessionUpdate'})` broadcasts from the background as captures complete. The single-tab case reuses the same code path with a 1-entry session and a collapsed sidebar. `chrome.tabs.onRemoved` cleans up sessions when their viewer tab closes; SW hibernation is an accepted known limitation.

**Tech Stack:** Chrome MV3 extension (vanilla JS, no build step, no test framework). `lib/jszip.min.js` is already vendored. Spec: `docs/superpowers/specs/2026-04-13-gallery-viewer-design.md`.

---

## Conventions

- **No test framework exists.** TDD steps are replaced with "reload extension + manual verification" steps. Each task ends with a verification step before its commit.
- **Exact file paths** are given for every edit. Line numbers refer to the baseline files as of commit `6327bd5` (plan baseline); they will drift as you work — use surrounding context to locate edits.
- **Commits are small and scoped** to match the project's existing style.
- **Do not touch** `popup/popup.js`. It already sends `startCapture` / `startCaptureAllTabs` messages, which Task 3 re-wires transparently from the background side.
- **Do not touch** `manifest.json`. Existing permissions (`debugger`, `activeTab`, `storage`, `tabs`) are sufficient.

## File Structure (end state)

| File | Role |
|---|---|
| `background/service-worker.js` | Adds `captureSessions`, session lifecycle, sessionInit/retryTab/sessionUpdate messaging, onRemoved cleanup. Existing `captureAllDevices` is unchanged. `captureMultipleTabs` is refactored into `captureSessionTabs`. |
| `viewer/viewer.html` | Adds sidebar + session header bar. Retains modal, PDF/HTML/ZIP buttons. |
| `viewer/viewer.css` | Adds sidebar layout, session status pill, retry button styles, single-tab collapse class. |
| `viewer/viewer.js` | Session-based init (loads sessionInit), sidebar/main rendering, live update subscriber, retry button handler, session-wide ZIP, scoped PDF/HTML. |
| `popup/popup.js` | Unchanged. |
| `manifest.json` | Unchanged. |
| `lib/jszip.min.js` | Already present; unchanged. |

## Task Overview

1. Background: session data structures and helpers
2. Background: session-aware capture flow
3. Background: wire entry points (command + both message handlers) to open a single viewer
4. Background: `sessionInit` and `retryTab` message handlers
5. Background: `chrome.tabs.onRemoved` cleanup
6. Viewer HTML: sidebar + session header restructure
7. Viewer CSS: sidebar layout + single-tab collapse
8. Viewer JS: session init + sidebar/main rendering
9. Viewer JS: live updates + retry button handler
10. Viewer JS: session-wide ZIP + scoped PDF/HTML
11. Manual QA pass

---

## Task 1: Background — session data structures and helpers

**Files:**
- Modify: `background/service-worker.js` (add new section near the top of the file, just after the existing `captureStore = {}` line)

Introduces a session index that groups multiple `captureStore[captureId]` entries under one `sessionId`. Adds small pure helpers used by later tasks. No behavior change yet.

- [ ] **Step 1: Add the `captureSessions` map and the session-id generator**

Open `background/service-worker.js`. Find the line:

```js
const captureStore = {}; // { captureId: { results, meta } }
```

Directly below it, insert:

```js
// --- Session index: groups multiple captureStore entries per capture run ---
// See docs/superpowers/specs/2026-04-13-gallery-viewer-design.md
const captureSessions = {};

function generateSessionId() {
  return 's_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}
```

- [ ] **Step 2: Add the session-creation helper**

Immediately below the `generateSessionId` function you just added, insert:

```js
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
```

- [ ] **Step 3: Add the session-update helpers**

Directly below `createSession`, insert:

```js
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
function finalizeSession(sessionId) {
  const session = captureSessions[sessionId];
  if (!session) return;
  const allTerminal = session.tabs.every(t => t.status === 'done' || t.status === 'error');
  if (allTerminal) {
    session.status = 'done';
    try {
      chrome.runtime.sendMessage({ type: 'sessionStatus', sessionId, status: 'done' })
        .catch(() => {});
    } catch {}
  }
}
```

- [ ] **Step 4: Reload the extension and verify no regressions**

In Chrome: `chrome://extensions` → click the refresh icon on MultiShot. Open the service worker DevTools (click "service worker"). In the console, type:

```js
captureSessions
```

Expected: `{}` is printed (the variable exists and is an empty object). Type:

```js
generateSessionId()
```

Expected: a string starting with `s_`, e.g. `s_lxq34pz8ab1c`. No red errors in the console.

Also confirm that running a regular capture from the popup still works — click the extension icon, press the capture button — because this task should not change any existing behavior.

- [ ] **Step 5: Commit**

```bash
git add background/service-worker.js
git commit -m "$(cat <<'EOF'
feat(background): add captureSessions index + session helpers

Introduces an in-memory session index that will group multiple
captureStore entries under one sessionId. Pure additions, no
behavior change yet.
EOF
)"
```

---

## Task 2: Background — session-aware capture flow

**Files:**
- Modify: `background/service-worker.js` (replace `captureMultipleTabs` around line 523–538)

Refactors the multi-tab loop into a session-aware version that reports per-tab progress via `updateSessionTab` and finalizes the session at the end. Introduces a tiny wrapper so the single-tab path can reuse the same session lifecycle.

- [ ] **Step 1: Replace `captureMultipleTabs` with `captureSessionTabs`**

In `background/service-worker.js`, find the entire existing block:

```js
// Sequentially capture every tab and open a viewer for each
async function captureMultipleTabs(tabIds, enabledDeviceNames, fullPage) {
  const startTime = Date.now();
  const captureIds = [];
  for (let i = 0; i < tabIds.length; i++) {
    const tabId = tabIds[i];
    try {
      // Make the tab active so Emulation commands target the right tab UI
      await chrome.tabs.update(tabId, { active: true });
      await new Promise(r => setTimeout(r, 200));
      const id = await captureAllDevices(tabId, !!fullPage, enabledDeviceNames, startTime);
      if (id) captureIds.push(id);
    } catch {}
  }
  return captureIds;
}
```

Replace it with:

```js
// Capture every tab in a session sequentially, broadcasting per-tab progress
// updates so the viewer can live-update its sidebar. Each successful tab
// stores its captureId on the session entry, failures stay as status: 'error'.
async function captureSessionTabs(sessionId, enabledDeviceNames) {
  const session = captureSessions[sessionId];
  if (!session) return;
  const startTime = Date.now();
  const { fullPage } = session.meta;

  for (let i = 0; i < session.tabs.length; i++) {
    const tabEntry = session.tabs[i];
    updateSessionTab(sessionId, i, { status: 'capturing' });
    try {
      await chrome.tabs.update(tabEntry.tabId, { active: true });
      await new Promise(r => setTimeout(r, 200));
      const captureId = await captureAllDevices(
        tabEntry.tabId, !!fullPage, enabledDeviceNames, startTime,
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

  updateSessionTab(sessionId, tabIndex, {
    status: 'capturing', error: null, captureId: null,
  });

  // If the original captureId exists, drop its stored images so memory
  // doesn't leak on repeated retries.
  if (tabEntry.captureId && captureStore[tabEntry.captureId]) {
    delete captureStore[tabEntry.captureId];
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
    await chrome.tabs.update(tabEntry.tabId, { active: true });
    await new Promise(r => setTimeout(r, 200));
    const captureId = await captureAllDevices(
      tabEntry.tabId, !!session.meta.fullPage, session.meta.enabledDevices,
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

  finalizeSession(sessionId);
}
```

- [ ] **Step 2: Reload the extension**

In `chrome://extensions`, refresh MultiShot. Open the service worker console. Verify:

```js
typeof captureSessionTabs
```

Expected: `'function'`.

```js
typeof retrySessionTab
```

Expected: `'function'`.

Run the popup capture button once to make sure nothing throws (the entry points still call the old functions at this point — this is fine, we're wiring them in Task 3). Single-tab capture should still work unchanged.

- [ ] **Step 3: Commit**

```bash
git add background/service-worker.js
git commit -m "$(cat <<'EOF'
feat(background): session-aware capture + retry loop

Replaces captureMultipleTabs with captureSessionTabs which reports
per-tab progress through updateSessionTab. Adds retrySessionTab
for per-tab re-capture. Call sites still use the old pathway and
will be migrated in the next task.
EOF
)"
```

---

## Task 3: Background — wire entry points and open a single viewer

**Files:**
- Modify: `background/service-worker.js`
  - `openViewer` function (around line 542)
  - `chrome.commands.onCommand` listener (around line 550)
  - `startCapture` message handler (around line 594)
  - `startCaptureAllTabs` message handler (around line 603)

After this task, every capture (single tab OR all tabs) creates one session, opens exactly one viewer tab, and runs the session loop — matching the design.

- [ ] **Step 1: Replace `openViewer` with `openSessionViewer`**

Find:

```js
// --- Viewer (always new tab) ---

async function openViewer(captureId) {
  const viewerUrl = chrome.runtime.getURL('viewer/viewer.html') + '#' + captureId;
  await chrome.tabs.create({ url: viewerUrl });
}
```

Replace with:

```js
// --- Viewer (always new tab, one tab per session) ---

async function openSessionViewer(sessionId) {
  const viewerUrl = chrome.runtime.getURL('viewer/viewer.html') + '#' + sessionId;
  const tab = await chrome.tabs.create({ url: viewerUrl });
  const session = captureSessions[sessionId];
  if (session) session.viewerTabId = tab.id;
  return tab.id;
}
```

- [ ] **Step 2: Update the `chrome.commands.onCommand` listener to use sessions**

Find the entire existing listener (the whole `chrome.commands.onCommand.addListener(async (command) => { ... });` block). Replace its inner `if (target === 'all') { ... } else { ... }` body with the following unified session flow:

```js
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
```

- [ ] **Step 3: Add the `collectTabInfos` helper used by all three entry points**

Directly above the `chrome.commands.onCommand.addListener` block, insert:

```js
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
```

- [ ] **Step 4: Update the `startCapture` message handler**

Find:

```js
if (msg.type === 'startCapture') {
  const { tabId, fullPage, enabledDevices } = msg;
  captureAllDevices(tabId, fullPage, enabledDevices).then(captureId => {
    if (captureId) openViewer(captureId);
  });
  sendResponse({ ok: true });
  return true;
}
```

Replace with:

```js
if (msg.type === 'startCapture') {
  const { tabId, fullPage, enabledDevices } = msg;
  (async () => {
    let info = { tabId, url: '', title: '', favicon: '' };
    try {
      const t = await chrome.tabs.get(tabId);
      info = { tabId, url: t.url || '', title: t.title || '', favicon: t.favIconUrl || '' };
    } catch {}
    const sessionId = createSession([info], { enabledDevices, fullPage });
    await openSessionViewer(sessionId);
    captureSessionTabs(sessionId, enabledDevices);
  })();
  sendResponse({ ok: true });
  return true;
}
```

- [ ] **Step 5: Update the `startCaptureAllTabs` message handler**

Find:

```js
if (msg.type === 'startCaptureAllTabs') {
  const { tabIds, enabledDevices, fullPage } = msg;
  captureMultipleTabs(tabIds, enabledDevices, fullPage).then(ids => {
    for (const id of ids) openViewer(id);
  });
  sendResponse({ ok: true });
  return true;
}
```

Replace with:

```js
if (msg.type === 'startCaptureAllTabs') {
  const { tabIds, enabledDevices, fullPage } = msg;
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
  })();
  sendResponse({ ok: true });
  return true;
}
```

- [ ] **Step 6: Reload and verify three capture paths still work end-to-end**

Reload MultiShot in `chrome://extensions`. Note: the viewer does not yet know how to read sessions, so it will show its current "No captures available" error — that is **expected**. What we are verifying here is that each entry point creates a session and opens exactly **one** viewer tab (not N).

From the service worker DevTools console, run:

```js
Object.keys(captureSessions)
```

before/after each of the following:

1. Single-tab capture via popup button on an ordinary web page (e.g. `https://example.com`) → 1 new key in `captureSessions`, 1 new viewer tab opens, viewer will show its error placeholder. Sidebar/session UI doesn't exist yet — that's Task 6+.
2. All-tabs capture via popup button with 3 regular tabs open → 1 new key in `captureSessions` whose `.tabs.length === 3`, still only **1** viewer tab opens.
3. Keyboard shortcut `Cmd+Shift+S` with `target=current` and `target=all` → same behavior.

From the console check:

```js
const s = Object.values(captureSessions).pop();
s.tabs.map(t => `${t.status} ${t.url}`)
```

Expected: after all three captures finish, the latest session's tabs should all show `done https://...` (or `error ...` for genuinely failing tabs).

- [ ] **Step 7: Commit**

```bash
git add background/service-worker.js
git commit -m "$(cat <<'EOF'
feat(background): route all captures through sessions + single viewer

Command handler and both message handlers now build a session,
open exactly one viewer tab, and run captureSessionTabs. The
viewer side still expects the old captureId format — that's the
next task.
EOF
)"
```

---

## Task 4: Background — `sessionInit` and `retryTab` message handlers

**Files:**
- Modify: `background/service-worker.js` (inside the existing `chrome.runtime.onMessage.addListener` block)

Adds the two new inbound messages the viewer needs. Also deletes the obsolete `viewerReady` handler since nothing will call it after Task 8.

- [ ] **Step 1: Add the `sessionInit` handler**

Inside the existing `chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => { ... })`, add (immediately after the `startCaptureAllTabs` handler block):

```js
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
```

- [ ] **Step 2: Add the `retryTab` handler**

Directly below the `sessionInit` handler block, add:

```js
if (msg.type === 'retryTab') {
  const { sessionId, tabIndex } = msg;
  retrySessionTab(sessionId, tabIndex);
  sendResponse({ ok: true });
  return true;
}
```

Note: `retrySessionTab` is fire-and-forget from the handler's perspective — the viewer watches for `sessionUpdate` broadcasts to see the result. `return true` is still required so Chrome keeps the message channel alive while `sendResponse` runs.

- [ ] **Step 3: Add a `getCapture` helper for the viewer's main pane**

The main pane needs the full `{results, meta}` for whichever tab the user has selected. Add below `retryTab`:

```js
if (msg.type === 'getCapture') {
  const data = captureStore[msg.captureId];
  sendResponse(data || null);
  return true;
}
```

- [ ] **Step 4: Delete the obsolete `viewerReady` handler**

Find:

```js
if (msg.type === 'viewerReady') {
  const data = captureStore[msg.captureId];
  if (data) {
    sendResponse(data);
  } else {
    sendResponse({ results: [], meta: {} });
  }
  return true;
}
```

Delete the entire block. Nothing calls it after Task 8 is merged, and we are rewriting the viewer in this same PR — no external consumers.

- [ ] **Step 5: Reload and smoke-test via the service worker console**

Reload the extension. Fire a single-tab capture. From the service worker console:

```js
const sid = Object.keys(captureSessions).pop();
await chrome.runtime.sendMessage({ type: 'sessionInit', sessionId: sid })
```

Expected: returns `{ ok: true, session: {..., tabs: [{..., capture: {results: [...], meta: {...}}}]}}`. Verify `tabs[0].capture.results` contains at least one entry with a `dataUrl`.

```js
await chrome.runtime.sendMessage({ type: 'sessionInit', sessionId: 'nope' })
```

Expected: `{ ok: false, error: 'session_expired' }`.

- [ ] **Step 6: Commit**

```bash
git add background/service-worker.js
git commit -m "$(cat <<'EOF'
feat(background): add sessionInit/retryTab/getCapture handlers

Removes the now-unused viewerReady handler. The viewer rewrite
in the upcoming tasks consumes these new messages.
EOF
)"
```

---

## Task 5: Background — `chrome.tabs.onRemoved` cleanup

**Files:**
- Modify: `background/service-worker.js` (add a new listener near the bottom of the file, just after the existing message handler block)

When the user closes a viewer tab, we want to drop its session and any referenced `captureStore` entries so memory doesn't grow across multiple capture runs.

- [ ] **Step 1: Add the listener**

At the very end of `background/service-worker.js`, append:

```js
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
```

- [ ] **Step 2: Reload and verify via the console**

Reload the extension. Fire any capture (single or all-tabs). From the service worker console:

```js
Object.keys(captureSessions).length
```

Note the count. Close the viewer tab that just opened. Back in the console:

```js
Object.keys(captureSessions).length
```

Expected: decremented by 1.

Also verify that closing a non-viewer tab (e.g. any ordinary browser tab) does **not** affect `captureSessions` — the count should stay the same.

- [ ] **Step 3: Commit**

```bash
git add background/service-worker.js
git commit -m "$(cat <<'EOF'
feat(background): drop session when its viewer tab closes

Prevents unbounded growth of captureSessions + captureStore
across repeated capture runs. SW hibernation remains the only
path that loses state — accepted per spec.
EOF
)"
```

---

## Task 6: Viewer HTML — sidebar + session header restructure

**Files:**
- Modify: `viewer/viewer.html`

Restructures the viewer shell to have a header bar (with a session progress indicator), a sidebar (list of tab entries), and a main pane. Keeps the modal and existing script tags intact.

- [ ] **Step 1: Replace `<body>` contents**

Open `viewer/viewer.html`. Replace everything between `<body>` and `</body>` with:

```html
  <header class="toolbar" id="toolbar">
    <h1 class="toolbar-title">MultiShot</h1>
    <div class="toolbar-meta">
      <span id="sessionLabel" class="meta-url"></span>
      <span id="sessionProgress" class="meta-time"></span>
    </div>
    <div class="toolbar-actions" id="toolbarActions" hidden>
      <button class="toolbar-btn" id="downloadAllBtn" title="Download session as ZIP">ZIP</button>
      <button class="toolbar-btn" id="exportPdfBtn" title="Export selected tab as PDF">PDF</button>
      <button class="toolbar-btn" id="exportHtmlBtn" title="Export selected tab as HTML report">HTML</button>
    </div>
  </header>

  <div class="layout" id="layout">
    <aside class="sidebar" id="sidebar" aria-label="Captured tabs">
      <ul class="sidebar-list" id="sidebarList"></ul>
    </aside>

    <main id="comparison" class="comparison">
      <div class="loading" id="loading">
        <div class="loading-columns">
          <div class="skeleton-col"><div class="skeleton"></div><span>Desktop</span></div>
          <div class="skeleton-col"><div class="skeleton"></div><span>Tablet</span></div>
          <div class="skeleton-col"><div class="skeleton"></div><span>Mobile</span></div>
        </div>
        <p class="loading-text">Loading screenshots...</p>
      </div>
    </main>
  </div>

  <div id="modal" class="modal">
    <div class="modal-backdrop"></div>
    <div class="modal-content">
      <img id="modalImg" class="modal-img" alt="">
      <div class="modal-info" id="modalInfo"></div>
      <button class="modal-close" aria-label="Close">&times;</button>
      <button class="modal-nav modal-prev" aria-label="Previous">&#8249;</button>
      <button class="modal-nav modal-next" aria-label="Next">&#8250;</button>
    </div>
  </div>

  <script src="../lib/jspdf.umd.min.js"></script>
  <script src="../lib/jszip.min.js"></script>
  <script src="viewer.js"></script>
```

Key changes versus before:
- The existing `<span id="capturedUrl">` and `<span id="capturedTime">` are replaced with `<span id="sessionLabel">` and `<span id="sessionProgress">` — the viewer JS will populate these based on the session.
- `<main id="comparison">` is now wrapped in a new `<div class="layout">` alongside an `<aside class="sidebar">`.
- Modal + script tags are unchanged.

- [ ] **Step 2: Reload and visual sanity check**

Reload the extension. Fire a single-tab capture. The viewer will still fail to populate (JS rewrite happens in Task 8), but verify:

1. The new sidebar `<aside>` and layout `<div>` are present in DevTools Elements.
2. No console errors from the HTML change (script loading still works).
3. The PDF/HTML/ZIP buttons exist in the toolbar (hidden for now, via `toolbarActions hidden`).

- [ ] **Step 3: Commit**

```bash
git add viewer/viewer.html
git commit -m "$(cat <<'EOF'
refactor(viewer): sidebar-aware HTML skeleton

Wraps comparison in a layout div alongside a new sidebar aside.
Renames the toolbar meta spans to session-level names. JS rewrite
in follow-up tasks.
EOF
)"
```

---

## Task 7: Viewer CSS — sidebar layout + single-tab collapse

**Files:**
- Modify: `viewer/viewer.css`

Adds the styles required by the new HTML. No existing rules are removed — the sidebar/layout classes are additive.

- [ ] **Step 1: Append sidebar styles to `viewer.css`**

At the very end of `viewer/viewer.css`, append:

```css
/* --- Session layout (sidebar + main pane) --- */

.layout {
  display: grid;
  grid-template-columns: 280px 1fr;
  min-height: calc(100vh - 57px); /* header is ~57px tall */
}

.layout.single-tab {
  grid-template-columns: 1fr;
}

.layout.single-tab .sidebar {
  display: none;
}

.sidebar {
  background: #161616;
  border-right: 1px solid #2a2a2a;
  overflow-y: auto;
  max-height: calc(100vh - 57px);
  position: sticky;
  top: 57px;
}

.sidebar-list {
  list-style: none;
  padding: 8px;
  margin: 0;
}

.sidebar-item {
  display: grid;
  grid-template-columns: 64px 1fr;
  gap: 10px;
  padding: 8px;
  border-radius: 6px;
  cursor: pointer;
  margin-bottom: 4px;
  border: 1px solid transparent;
  transition: background 0.15s, border-color 0.15s;
}

.sidebar-item:hover {
  background: #1f1f1f;
}

.sidebar-item.is-selected {
  background: #1f2c33;
  border-color: #4fc3f7;
}

.sidebar-item.is-error {
  border-color: rgba(239, 83, 80, 0.4);
}

.sidebar-thumb {
  width: 64px;
  height: 40px;
  background: #2d2d2d;
  border-radius: 3px;
  overflow: hidden;
  position: relative;
  flex-shrink: 0;
}

.sidebar-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top center;
  display: block;
}

.sidebar-thumb.is-pending,
.sidebar-thumb.is-capturing {
  background: linear-gradient(90deg, #2d2d2d 25%, #3d3d3d 50%, #2d2d2d 75%);
  background-size: 200% 100%;
  animation: shimmer 1.5s infinite;
}

.sidebar-thumb.is-error {
  background: rgba(239, 83, 80, 0.15);
  display: flex;
  align-items: center;
  justify-content: center;
  color: #ef5350;
  font-size: 18px;
  font-weight: 700;
}

.sidebar-thumb.is-error::after {
  content: '!';
}

.sidebar-body {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  justify-content: center;
}

.sidebar-title {
  font-size: 12px;
  color: #e0e0e0;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  display: flex;
  align-items: center;
  gap: 6px;
}

.sidebar-favicon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.sidebar-url {
  font-family: 'SF Mono', 'Consolas', monospace;
  font-size: 10px;
  color: #666;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sidebar-error {
  font-size: 10px;
  color: #ef5350;
  white-space: normal;
  line-height: 1.3;
}

.sidebar-retry {
  margin-top: 4px;
  padding: 3px 8px;
  background: rgba(79, 195, 247, 0.12);
  color: #4fc3f7;
  border: 1px solid rgba(79, 195, 247, 0.4);
  border-radius: 10px;
  font-size: 10px;
  font-weight: 600;
  cursor: pointer;
  align-self: start;
}

.sidebar-retry:hover {
  background: rgba(79, 195, 247, 0.25);
  color: #fff;
}

/* Session progress chip inside the toolbar */
.session-progress-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  background: rgba(79, 195, 247, 0.1);
  color: #4fc3f7;
  border-radius: 10px;
  font-size: 10px;
  font-weight: 600;
  font-family: 'SF Mono', 'Consolas', monospace;
}

/* Session-expired fallback */
.session-expired {
  padding: 60px 24px;
  text-align: center;
  color: #ef5350;
  font-size: 14px;
}

/* Main pane: session-level error placeholder for the selected tab */
.pane-error {
  padding: 40px 24px;
  text-align: center;
  color: #ef5350;
  font-size: 13px;
}

.pane-error button {
  display: block;
  margin: 16px auto 0;
  padding: 6px 14px;
  background: rgba(79, 195, 247, 0.12);
  color: #4fc3f7;
  border: 1px solid rgba(79, 195, 247, 0.4);
  border-radius: 16px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.pane-error button:hover {
  background: rgba(79, 195, 247, 0.25);
  color: #fff;
}
```

- [ ] **Step 2: Reload the extension and eyeball the toolbar + empty layout**

Reload the extension, fire a capture. The viewer still won't render proper content (Task 8), but confirm:

1. The toolbar is visible and the PDF/HTML/ZIP buttons appear once `toolbarActions` stops being hidden — for now they stay hidden.
2. Opening the viewer and resizing the window does not produce layout glitches (the grid is 280px + flexible).
3. No CSS parse errors in DevTools.

- [ ] **Step 3: Commit**

```bash
git add viewer/viewer.css
git commit -m "$(cat <<'EOF'
style(viewer): sidebar grid layout + session progress styles

Adds .layout, .sidebar, .sidebar-item, thumbnail states, retry
button, and session-expired fallback. Keeps existing comparison
styles intact.
EOF
)"
```

---

## Task 8: Viewer JS — session init + sidebar/main rendering

**Files:**
- Modify: `viewer/viewer.js`

This is the largest single-file change. The existing module-level `results` and `meta` variables are replaced by a `session` object. The `init()` function now talks to `sessionInit`. New functions render the sidebar and the main pane. Retry/live-updates/exports are kept in place (they'll be wired in Task 9 and 10).

- [ ] **Step 1: Replace the top-of-file state declarations and `init()`**

Open `viewer/viewer.js`. Find the top of the file:

```js
let results = [];
let meta = {};
let currentModalIndex = -1;
```

Replace that block with:

```js
// --- Session-based viewer state ---
let session = null;       // { status, meta, tabs: [...] } – mirrors background session
let sessionId = '';
let selectedTabIndex = 0;
let currentModalIndex = -1;
```

Next, find the existing `init()` function (starts with `async function init() { ... }`, ends before `function showError`). Replace the entire `init()` function with:

```js
async function init() {
  try {
    sessionId = location.hash.slice(1);
    if (!sessionId) {
      showSessionExpired();
      return;
    }

    const response = await chrome.runtime.sendMessage({
      type: 'sessionInit', sessionId,
    });

    if (!response || !response.ok || !response.session) {
      showSessionExpired();
      return;
    }

    session = response.session;

    if (session.tabs.length === 1) {
      document.getElementById('layout').classList.add('single-tab');
    }

    document.title = buildDocTitle(session);
    renderSessionHeader();
    renderSidebar();

    // Default the main pane to the first tab
    selectedTabIndex = 0;
    renderMainPane();

    // Show toolbar actions
    toolbarActions.hidden = false;
    updateToolbarButtons();
  } catch (e) {
    showSessionExpired(`初期化に失敗しました: ${e.message}`);
  }
}

function showSessionExpired(message) {
  const layout = document.getElementById('layout');
  if (layout) layout.remove();
  const loading = document.getElementById('loading');
  if (loading) loading.remove();
  const body = document.body;
  const div = document.createElement('div');
  div.className = 'session-expired';
  div.textContent = message
    || 'セッションが失効しました。もう一度キャプチャを実行してください。';
  body.appendChild(div);
}

function buildDocTitle(s) {
  if (s.tabs.length === 1) {
    const t = s.tabs[0];
    return `${t.title || hostFromUrl(t.url) || 'MultiShot'} - MultiShot`;
  }
  return `MultiShot - ${s.tabs.length}件キャプチャ`;
}

function hostFromUrl(u) {
  try { return new URL(u).hostname; } catch { return ''; }
}
```

- [ ] **Step 2: Update the DOM element lookups**

Find:

```js
const comparison = document.getElementById('comparison');
const loading = document.getElementById('loading');
const capturedUrl = document.getElementById('capturedUrl');
const capturedTime = document.getElementById('capturedTime');
const toolbarActions = document.getElementById('toolbarActions');
const modal = document.getElementById('modal');
const modalImg = document.getElementById('modalImg');
const modalInfo = document.getElementById('modalInfo');
```

Replace with:

```js
const comparison = document.getElementById('comparison');
const loading = document.getElementById('loading');
const sessionLabel = document.getElementById('sessionLabel');
const sessionProgress = document.getElementById('sessionProgress');
const sidebarList = document.getElementById('sidebarList');
const toolbarActions = document.getElementById('toolbarActions');
const modal = document.getElementById('modal');
const modalImg = document.getElementById('modalImg');
const modalInfo = document.getElementById('modalInfo');
```

- [ ] **Step 3: Add `renderSessionHeader`, `renderSidebar`, and `renderMainPane`**

Below the existing `showError(...)` function (leave `showError` as-is for now; it's still referenced elsewhere), append these three new functions:

```js
function renderSessionHeader() {
  if (session.tabs.length === 1) {
    const t = session.tabs[0];
    sessionLabel.textContent = t.url || '';
  } else {
    sessionLabel.textContent = `MultiShot - ${session.tabs.length}件キャプチャ`;
  }
  updateSessionProgressChip();
}

function updateSessionProgressChip() {
  const total = session.tabs.length;
  const done = session.tabs.filter(t => t.status === 'done').length;
  const errored = session.tabs.filter(t => t.status === 'error').length;
  const pending = total - done - errored;

  if (pending === 0) {
    sessionProgress.textContent = errored
      ? `${done}/${total} 完了 (${errored} 失敗)`
      : `${done}/${total} 完了`;
    sessionProgress.className = 'meta-time';
  } else {
    sessionProgress.textContent = `${done + errored}/${total} 完了`;
    sessionProgress.className = 'session-progress-chip';
  }
}

function renderSidebar() {
  sidebarList.innerHTML = '';
  session.tabs.forEach((tab, i) => {
    sidebarList.appendChild(buildSidebarItem(tab, i));
  });
}

function buildSidebarItem(tab, i) {
  const li = document.createElement('li');
  li.className = 'sidebar-item';
  li.dataset.tabIndex = String(i);
  if (i === selectedTabIndex) li.classList.add('is-selected');
  if (tab.status === 'error') li.classList.add('is-error');

  const thumb = document.createElement('div');
  thumb.className = 'sidebar-thumb';
  if (tab.status === 'pending') thumb.classList.add('is-pending');
  else if (tab.status === 'capturing') thumb.classList.add('is-capturing');
  else if (tab.status === 'error') thumb.classList.add('is-error');
  else if (tab.status === 'done') {
    const thumbUrl = pickThumbDataUrl(tab);
    if (thumbUrl) {
      const img = document.createElement('img');
      img.src = thumbUrl;
      img.alt = '';
      thumb.appendChild(img);
    }
  }
  li.appendChild(thumb);

  const body = document.createElement('div');
  body.className = 'sidebar-body';

  const title = document.createElement('div');
  title.className = 'sidebar-title';
  if (tab.favicon) {
    const fav = document.createElement('img');
    fav.className = 'sidebar-favicon';
    fav.src = tab.favicon;
    fav.alt = '';
    fav.addEventListener('error', () => fav.remove());
    title.appendChild(fav);
  }
  const titleText = document.createElement('span');
  titleText.textContent = tab.title || hostFromUrl(tab.url) || '(no title)';
  title.appendChild(titleText);
  body.appendChild(title);

  if (tab.status === 'error') {
    const err = document.createElement('div');
    err.className = 'sidebar-error';
    err.textContent = tab.error || 'キャプチャに失敗しました';
    body.appendChild(err);

    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'sidebar-retry';
    retry.textContent = '再試行';
    retry.addEventListener('click', (e) => {
      e.stopPropagation();
      handleRetryTab(i);
    });
    body.appendChild(retry);
  } else {
    const url = document.createElement('div');
    url.className = 'sidebar-url';
    url.textContent = hostFromUrl(tab.url);
    body.appendChild(url);
  }

  li.appendChild(body);

  li.addEventListener('click', () => {
    selectTab(i);
  });

  return li;
}

// Preferred thumbnail device selection:
// 1. A device literally named "Desktop" if present
// 2. Otherwise the first enabled device in session.meta.enabledDevices
// 3. Otherwise the first result with a dataUrl
function pickThumbDataUrl(tab) {
  if (!tab.capture || !tab.capture.results) return null;
  const results = tab.capture.results;
  const enabled = (session && session.meta && session.meta.enabledDevices) || [];

  const byName = (name) => results.find(r => r.name === name && r.dataUrl);
  const desktop = byName('Desktop');
  if (desktop) return desktop.dataUrl;

  for (const name of enabled) {
    const r = byName(name);
    if (r) return r.dataUrl;
  }
  const firstOk = results.find(r => r.dataUrl);
  return firstOk ? firstOk.dataUrl : null;
}

function selectTab(i) {
  if (i === selectedTabIndex) return;
  selectedTabIndex = i;
  // Update sidebar selection classes without a full re-render
  const items = sidebarList.querySelectorAll('.sidebar-item');
  items.forEach((el, idx) => el.classList.toggle('is-selected', idx === i));
  renderMainPane();
}

function renderMainPane() {
  comparison.innerHTML = '';
  const tab = session.tabs[selectedTabIndex];
  if (!tab) return;

  if (tab.status === 'pending' || tab.status === 'capturing') {
    const holder = document.createElement('div');
    holder.className = 'loading';
    holder.innerHTML = `
      <div class="loading-columns">
        <div class="skeleton-col"><div class="skeleton"></div><span>Desktop</span></div>
        <div class="skeleton-col"><div class="skeleton"></div><span>Tablet</span></div>
        <div class="skeleton-col"><div class="skeleton"></div><span>Mobile</span></div>
      </div>
      <p class="loading-text">Capturing...</p>
    `;
    comparison.appendChild(holder);
    return;
  }

  if (tab.status === 'error') {
    const err = document.createElement('div');
    err.className = 'pane-error';
    err.textContent = tab.error || 'キャプチャに失敗しました';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = '再試行';
    retry.addEventListener('click', () => handleRetryTab(selectedTabIndex));
    err.appendChild(retry);
    comparison.appendChild(err);
    return;
  }

  // status === 'done'
  const capture = tab.capture;
  if (!capture || !capture.results || capture.results.length === 0) {
    const err = document.createElement('div');
    err.className = 'pane-error';
    err.textContent = 'キャプチャ結果が見つかりません。';
    comparison.appendChild(err);
    return;
  }

  const columnsDiv = document.createElement('div');
  columnsDiv.className = 'columns';
  capture.results.forEach((result, index) => {
    columnsDiv.appendChild(buildDeviceColumn(result, index));
  });
  comparison.appendChild(columnsDiv);
}
```

- [ ] **Step 4: Refactor the existing column-building into `buildDeviceColumn`**

Find the existing `renderComparison()` function. Replace its entire body with a thin delegator to `buildDeviceColumn`, then extract the per-column logic:

```js
function renderComparison() {
  // Retained only so any stray reference doesn't crash. New code paths use
  // renderMainPane() which calls buildDeviceColumn directly.
  renderMainPane();
}

function buildDeviceColumn(result, index) {
  const col = document.createElement('div');
  col.className = 'column';

  const header = document.createElement('div');
  header.className = 'column-header';

  const h2 = document.createElement('h2');
  h2.textContent = result.name;
  header.appendChild(h2);

  const info = document.createElement('span');
  info.className = 'device-info';
  info.textContent = `${result.width}\u00d7${result.height} @${result.scaleFactor}x`;
  header.appendChild(info);

  col.appendChild(header);

  if (result.dataUrl) {
    const wrapper = document.createElement('div');
    wrapper.className = 'screenshot-wrapper';
    wrapper.setAttribute('role', 'button');
    wrapper.setAttribute('tabindex', '0');
    wrapper.setAttribute('aria-label', `Enlarge ${result.name} screenshot`);

    const img = document.createElement('img');
    img.src = result.dataUrl;
    img.alt = `${result.name} screenshot (${result.width}x${result.height})`;
    img.addEventListener('error', () => {
      wrapper.innerHTML = '<div class="screenshot-error">Image failed to load</div>';
    });
    wrapper.appendChild(img);

    const overlay = document.createElement('div');
    overlay.className = 'actions-overlay';

    const dlBtn = document.createElement('button');
    dlBtn.className = 'overlay-btn';
    dlBtn.title = 'Download PNG';
    dlBtn.setAttribute('aria-label', `Download ${result.name} screenshot`);
    dlBtn.innerHTML = ICON_DOWNLOAD + '<span class="overlay-btn-label">DL</span>';
    dlBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      downloadImage(result);
    });
    overlay.appendChild(dlBtn);

    const copyBtn = document.createElement('button');
    copyBtn.className = 'overlay-btn';
    copyBtn.title = 'Copy to clipboard';
    copyBtn.setAttribute('aria-label', `Copy ${result.name} screenshot to clipboard`);
    copyBtn.innerHTML = ICON_COPY + '<span class="overlay-btn-label">Copy</span>';
    copyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      copyImage(result, copyBtn);
    });
    overlay.appendChild(copyBtn);

    wrapper.appendChild(overlay);

    wrapper.addEventListener('click', () => openModal(index));
    wrapper.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openModal(index);
      }
    });

    col.appendChild(wrapper);
  } else {
    const errorDiv = document.createElement('div');
    errorDiv.className = 'screenshot-error';
    errorDiv.textContent = result.error || 'Failed to capture';
    col.appendChild(errorDiv);
  }

  return col;
}
```

- [ ] **Step 5: Update `downloadImage` and `getHostname` to use the selected tab**

Find the existing `getHostname()`:

```js
function getHostname() {
  try {
    return new URL(meta.url).hostname;
  } catch {
    return 'screenshot';
  }
}
```

Replace with:

```js
function selectedTab() {
  return session && session.tabs[selectedTabIndex];
}

function selectedCapture() {
  const t = selectedTab();
  return t && t.capture ? t.capture : null;
}

function getHostname() {
  const t = selectedTab();
  try {
    return new URL(t && t.url || '').hostname;
  } catch {
    return 'screenshot';
  }
}
```

Find the existing `downloadImage`:

```js
function downloadImage(result) {
  const filename = `${getHostname()}-${result.name.toLowerCase()}-${result.width}x${result.height}-${getTimestamp()}.png`;
  ...
}
```

Leave its body unchanged — it already calls `getHostname()`, which now routes through the selected tab.

- [ ] **Step 6: Update the modal `navigateModal` to use the selected capture**

Find:

```js
function navigateModal(direction) {
  const validIndices = results
    .map((r, i) => r.dataUrl ? i : -1)
    .filter(i => i >= 0);
  ...
}
```

Replace `results` with `(selectedCapture()?.results || [])`:

```js
function navigateModal(direction) {
  const all = selectedCapture()?.results || [];
  const validIndices = all
    .map((r, i) => r.dataUrl ? i : -1)
    .filter(i => i >= 0);

  const currentPos = validIndices.indexOf(currentModalIndex);
  if (currentPos < 0) return;

  const nextPos = (currentPos + direction + validIndices.length) % validIndices.length;
  openModal(validIndices[nextPos]);
}
```

Also update `openModal`:

```js
function openModal(index) {
  currentModalIndex = index;
  const cap = selectedCapture();
  const result = cap && cap.results && cap.results[index];
  if (!result || !result.dataUrl) return;

  modalImg.src = result.dataUrl;
  modalImg.alt = `${result.name} screenshot (${result.width}x${result.height})`;
  modalInfo.textContent = `${result.name} ${result.width}\u00d7${result.height} @${result.scaleFactor}x`;
  modal.classList.add('is-open');
  document.body.style.overflow = 'hidden';
}
```

- [ ] **Step 7: Add a stub `updateToolbarButtons` (real logic in Task 10)**

At the bottom of the file, above `init();`, insert:

```js
// Real enabling logic lives in Task 10 (session-wide ZIP). For now,
// just unconditionally show the buttons once the session is loaded.
function updateToolbarButtons() {
  const btn = document.getElementById('downloadAllBtn');
  if (btn) btn.disabled = false;
}
```

- [ ] **Step 8: Add a stub `handleRetryTab` (real logic in Task 9)**

Directly below `updateToolbarButtons`, insert:

```js
// Real retry handler is wired in Task 9. Stub here so the sidebar
// buttons don't throw if someone clicks them mid-implementation.
function handleRetryTab(_tabIndex) {
  console.warn('handleRetryTab not yet wired (Task 9)');
}
```

- [ ] **Step 9: Reload and manually verify session rendering**

Reload the extension. Fire a **single-tab** capture on `https://example.com`:

1. Expected: viewer opens, title reads `Example Domain - MultiShot`, the sidebar is visually absent (due to `.single-tab` class), the main pane shows Desktop/Tablet/Mobile columns as before.
2. Click one of the columns → modal opens, arrow-key navigation still works.

Fire an **all-tabs** capture with 3 regular tabs open (e.g. `example.com`, `wikipedia.org`, `news.ycombinator.com`):

1. Expected: viewer opens with a sidebar showing 3 items with favicons and titles. Initially each row has a shimmer thumbnail placeholder (because captures are still running at the moment the viewer opens — the page is literally the first rendered state).
2. After captures complete, **manually refresh the viewer tab** for now (live updates come in Task 9). Expected: sidebar thumbnails become real Desktop screenshots, clicking any row swaps the main pane to that tab's captures. Toolbar reads `MultiShot - 3件キャプチャ`, progress chip reads `3/3 完了`.
3. Close viewer tab, fire a new 3-tab capture, verify only 1 new viewer opens.

- [ ] **Step 10: Commit**

```bash
git add viewer/viewer.js
git commit -m "$(cat <<'EOF'
feat(viewer): session-based init + sidebar/main rendering

Replaces the single-capture init path with sessionInit. Adds
sidebar rendering (skeleton → thumb → error), main pane rendering
per selected tab, single-tab sidebar collapse, modal selection
scoped to the selected tab. Retry handler and live updates are
stubbed — wired in the next task.
EOF
)"
```

---

## Task 9: Viewer JS — live updates + retry button handler

**Files:**
- Modify: `viewer/viewer.js`

Wires `chrome.runtime.onMessage` so the viewer applies `sessionUpdate` broadcasts as they arrive from the background. Also implements the real `handleRetryTab`. After this task the sidebar fills in live without any manual refresh.

- [ ] **Step 1: Replace the `handleRetryTab` stub with the real implementation**

Find (from Task 8):

```js
function handleRetryTab(_tabIndex) {
  console.warn('handleRetryTab not yet wired (Task 9)');
}
```

Replace with:

```js
function handleRetryTab(tabIndex) {
  const tab = session.tabs[tabIndex];
  if (!tab) return;
  // Optimistic local update — background will broadcast the same thing,
  // but reflecting it immediately avoids a flicker.
  applyTabPatch(tabIndex, { status: 'capturing', error: null, captureId: null });
  if (tabIndex === selectedTabIndex) renderMainPane();
  chrome.runtime.sendMessage({ type: 'retryTab', sessionId, tabIndex });
}
```

- [ ] **Step 2: Add `applyTabPatch` and the onMessage subscriber**

Directly above `updateToolbarButtons`, insert:

```js
// Merge a patch into the local session state. Also refreshes the
// sidebar row for that tab and, if the patch changed the selected tab,
// the main pane.
function applyTabPatch(tabIndex, patch) {
  const tab = session.tabs[tabIndex];
  if (!tab) return;
  Object.assign(tab, patch);

  // Replace the sidebar row in place so we don't lose scroll position.
  const row = sidebarList.querySelector(`.sidebar-item[data-tab-index="${tabIndex}"]`);
  if (row) {
    const rebuilt = buildSidebarItem(tab, tabIndex);
    row.replaceWith(rebuilt);
  }

  if (tabIndex === selectedTabIndex) renderMainPane();
  renderSessionHeader();
  updateToolbarButtons();
}

// Fetch the captureStore entry for a freshly-completed tab and attach
// it to the local session so renderMainPane / pickThumbDataUrl can use it.
async function hydrateTabCapture(tabIndex) {
  const tab = session.tabs[tabIndex];
  if (!tab || !tab.captureId || tab.capture) return;
  try {
    const capture = await chrome.runtime.sendMessage({
      type: 'getCapture', captureId: tab.captureId,
    });
    if (capture) {
      applyTabPatch(tabIndex, { capture });
    }
  } catch { /* ignore */ }
}

chrome.runtime.onMessage.addListener((msg) => {
  if (!session || !msg) return;
  if (msg.type !== 'sessionUpdate') return;
  if (msg.sessionId !== sessionId) return;

  applyTabPatch(msg.tabIndex, msg.patch || {});

  // If the tab just became 'done' with a captureId, fetch its capture
  // data so thumbnails and the main pane can show actual images.
  const patch = msg.patch || {};
  if (patch.status === 'done' && patch.captureId) {
    hydrateTabCapture(msg.tabIndex);
  }
});
```

- [ ] **Step 3: Reload and verify live updates**

Reload the extension. Open **3 ordinary tabs**, then fire an all-tabs capture.

Expected behavior:
1. Viewer tab opens immediately with 3 shimmer rows in the sidebar.
2. As each background capture completes, the corresponding row's thumbnail shimmers → a real screenshot, and the progress chip ticks `1/3 완료` → `2/3` → `3/3` (without any page refresh).
3. Click each row: the main pane updates to show that tab's device columns.
4. Force one tab to fail: open DevTools on one of the source tabs **before** starting the capture (this causes `debugger.attach` to fail with "Another debugger is already attached"), then fire the capture. Expected: that row ends in an error state with a visible "再試行" button and a red border.
5. Close the DevTools on the source tab, click the sidebar "再試行" button. Expected: the row flips back to shimmer, then to a real thumbnail on success.

- [ ] **Step 4: Commit**

```bash
git add viewer/viewer.js
git commit -m "$(cat <<'EOF'
feat(viewer): live sessionUpdate subscriber + retry handler

Adds applyTabPatch for in-place row updates, hydrateTabCapture
for lazy image fetch once a tab completes, and the chrome.runtime
.onMessage listener that consumes sessionUpdate broadcasts. The
retry button now rebroadcasts through the retryTab message.
EOF
)"
```

---

## Task 10: Viewer JS — session-wide ZIP + scoped PDF/HTML

**Files:**
- Modify: `viewer/viewer.js`

Replaces the existing per-capture ZIP export with a session-wide one that matches the spec's `<domain>/<safeTitle>__<device>.png` layout and skips failed tabs. Updates the ZIP button's enabled-state logic. Scopes PDF and HTML exports to the currently selected tab (they remain per-capture per the spec).

- [ ] **Step 1: Replace `downloadZip` with the session-wide implementation**

Find the existing `async function downloadZip() { ... }` and replace the entire function with:

```js
async function downloadZip() {
  const btn = document.getElementById('downloadAllBtn');
  btn.textContent = '...';
  btn.disabled = true;

  try {
    const zip = new JSZip();
    const ts = getTimestamp();
    const rootFolder = `multishot-${ts}`;

    const usedNames = new Set();
    const successfulTabs = session.tabs.filter(t => t.status === 'done' && t.capture);

    for (const tab of successfulTabs) {
      const domain = hostFromUrl(tab.url) || 'unknown';
      const safeTitle = sanitizeTitle(tab.title || 'page');
      for (const r of tab.capture.results) {
        if (!r.dataUrl) continue;
        let baseName = `${rootFolder}/${domain}/${safeTitle}__${r.name}.png`;
        let finalName = baseName;
        let suffix = 2;
        while (usedNames.has(finalName)) {
          finalName = `${rootFolder}/${domain}/${safeTitle}__${suffix}__${r.name}.png`;
          suffix += 1;
        }
        usedNames.add(finalName);
        zip.file(finalName, dataUrlToBase64(r.dataUrl), { base64: true });
      }
    }

    zip.file(`${rootFolder}/metadata.json`, JSON.stringify({
      createdAt: session.createdAt || new Date().toISOString(),
      fullPage: session.meta.fullPage,
      enabledDevices: session.meta.enabledDevices,
      tabs: session.tabs.map(t => ({
        url: t.url,
        title: t.title,
        status: t.status,
        error: t.error || null,
        devices: (t.capture && t.capture.results) ? t.capture.results.map(r => ({
          name: r.name, width: r.width, height: r.height,
          scaleFactor: r.scaleFactor, hasImage: !!r.dataUrl,
        })) : [],
      })),
    }, null, 2));

    const blob = await zip.generateAsync({ type: 'blob' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${rootFolder}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(a.href);
  } catch (e) {
    alert('ZIP export failed: ' + e.message);
  }

  btn.textContent = 'ZIP';
  btn.disabled = false;
  updateToolbarButtons();
}

// Remove characters that break file paths, preserve full-width text, cap length.
function sanitizeTitle(title) {
  const cleaned = title
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 64) || 'page';
}
```

- [ ] **Step 2: Replace the `updateToolbarButtons` stub with the real logic**

Find:

```js
function updateToolbarButtons() {
  const btn = document.getElementById('downloadAllBtn');
  if (btn) btn.disabled = false;
}
```

Replace with:

```js
function updateToolbarButtons() {
  const zipBtn = document.getElementById('downloadAllBtn');
  const pdfBtn = document.getElementById('exportPdfBtn');
  const htmlBtn = document.getElementById('exportHtmlBtn');

  // Session ZIP: enabled once the session is done AND at least one tab succeeded.
  const allTerminal = session.tabs.every(t => t.status === 'done' || t.status === 'error');
  const anySuccess = session.tabs.some(t => t.status === 'done' && t.capture);
  if (zipBtn) zipBtn.disabled = !(allTerminal && anySuccess);

  // PDF/HTML: enabled only when the currently selected tab has a capture.
  const hasCap = !!selectedCapture();
  if (pdfBtn) pdfBtn.disabled = !hasCap;
  if (htmlBtn) htmlBtn.disabled = !hasCap;
}
```

- [ ] **Step 3: Scope `exportPdf` and `exportHtml` to the selected tab**

Both functions currently read from module-level `results` / `meta`. Update their opening lines to use the selected tab's capture. Find `async function exportPdf()` and, at the top of its `try` block (just below `btn.disabled = true;`), insert:

```js
    const cap = selectedCapture();
    if (!cap || !cap.results) { throw new Error('no capture selected'); }
    const results = cap.results;
    const meta = cap.meta || {};
```

Within `exportPdf`, the subsequent references to `meta.url`, `meta.timestamp`, `validResults`, etc., will now resolve against the locally-scoped `results` and `meta` variables — no other body changes needed. (The original function body already refers to `results` and `meta` as free variables; the newly declared `const`s shadow them.)

Do the identical insertion at the top of `exportHtml`'s `try` block (just below `btn.disabled = true;`):

```js
    const cap = selectedCapture();
    if (!cap || !cap.results) { throw new Error('no capture selected'); }
    const results = cap.results;
    const meta = cap.meta || {};
```

- [ ] **Step 4: Also refresh toolbar buttons on tab select**

Find the existing `selectTab` function:

```js
function selectTab(i) {
  if (i === selectedTabIndex) return;
  selectedTabIndex = i;
  const items = sidebarList.querySelectorAll('.sidebar-item');
  items.forEach((el, idx) => el.classList.toggle('is-selected', idx === i));
  renderMainPane();
}
```

Add `updateToolbarButtons();` at the end so the PDF/HTML buttons reflect the new selection:

```js
function selectTab(i) {
  if (i === selectedTabIndex) return;
  selectedTabIndex = i;
  const items = sidebarList.querySelectorAll('.sidebar-item');
  items.forEach((el, idx) => el.classList.toggle('is-selected', idx === i));
  renderMainPane();
  updateToolbarButtons();
}
```

- [ ] **Step 5: Reload and verify exports**

Reload the extension. Fire an **all-tabs** capture with at least 3 diverse tabs (make sure at least 2 are on different domains).

1. **ZIP DL**: before the session finishes, the ZIP button must be **disabled**. After all tabs finish, click ZIP. Expected: a `multishot-YYYYMMDD-HHmm.zip` file downloads. Unzip it and verify the layout is:
   ```
   multishot-.../
     <domain1>/<safeTitle>__Desktop.png
     <domain1>/<safeTitle>__Mobile.png
     <domain2>/<safeTitle>__Desktop.png
     ...
     metadata.json
   ```
2. **PDF**: with Tab #2 selected in the sidebar, click PDF. Expected: a PDF named `<domain2>-multishot-<ts>.pdf` downloads and its pages show only Tab #2's captures.
3. **HTML**: same — the downloaded HTML contains only the selected tab's screenshots.
4. **All-failed session**: close all tabs except `chrome://extensions`, then fire an all-tabs capture. Expected: capturable tabs list is empty (existing pre-filter), no viewer opens. Good.
5. **Partial failure**: trigger one tab failure (DevTools open trick). After the session settles, the ZIP button is **enabled**, the errored tab appears in the sidebar with a retry button, and the ZIP output omits the errored tab but includes an entry in `metadata.json` with `status: 'error'` and its `error` message.
6. **Duplicate title collision**: open two tabs of the same domain with identical `<title>`, fire the session, export ZIP. Expected: the second file is renamed `<safeTitle>__2__<device>.png`.

- [ ] **Step 6: Commit**

```bash
git add viewer/viewer.js
git commit -m "$(cat <<'EOF'
feat(viewer): session-wide ZIP + scoped PDF/HTML exports

ZIP DL now walks the whole session and writes
<domain>/<safeTitle>__<device>.png with collision suffixes.
Failed tabs are skipped but listed in metadata.json. PDF and
HTML exports stay scoped to the currently selected tab and
disable when it has no capture.
EOF
)"
```

---

## Task 11: Manual QA pass

**Files:**
- None (exploratory testing)

After this task the feature is ready to ship. Work through the list end-to-end before marking the plan complete. If any step fails, file the repro, revert the broken task's commit or add a follow-up fix, and re-run.

- [ ] **Step 1: Happy-path single tab**

On `https://example.com`, open the popup, click capture. Expected: viewer opens, sidebar is hidden (`.single-tab` applied), main pane shows Desktop/Tablet/Mobile columns, modal enlarges and arrow-key navigates. Title tab is `Example Domain - MultiShot`.

- [ ] **Step 2: Happy-path all tabs (small)**

Open 3 distinct real-world tabs (e.g. `example.com`, `news.ycombinator.com`, `wikipedia.org`). Fire all-tabs capture. Expected:
- Exactly 1 viewer tab opens.
- 3 skeleton rows appear immediately.
- Each row hydrates live with a Desktop thumbnail as captures complete.
- Progress chip ticks 1/3, 2/3, 3/3.
- Clicking rows swaps the main pane.
- Keyboard `Cmd+Shift+S` reproduces the same behavior.

- [ ] **Step 3: Happy-path all tabs (large)**

Open **20 tabs**. Fire all-tabs capture. Expected:
- Sidebar scrolls cleanly.
- Viewer remains responsive during the run.
- ZIP DL produces a valid zip (<500MB) with 20 domains × N devices.
- No memory spikes that freeze Chrome (monitor the Chrome Task Manager).

- [ ] **Step 4: Failure + retry**

Pre-attach DevTools to one of the target tabs so `debugger.attach` fails. Fire all-tabs capture. Expected:
- That row ends in error with a red border and visible error message ("DevToolsを閉じてからもう一度お試しください").
- Retry button is visible in both the sidebar row and the main pane when the errored tab is selected.
- Close that tab's DevTools, click retry. Expected: row flips back to shimmer → success thumbnail. ZIP button stays enabled.

- [ ] **Step 5: Closed-tab retry**

Fire an all-tabs capture, force a failure as in Step 4. Before clicking retry, **close the source tab**. Click retry. Expected: row shows "タブが閉じられています", no extension crash.

- [ ] **Step 6: Viewer-tab close**

Fire a capture. Before it fully finishes, close the viewer tab mid-run. Expected:
- No unhandled promise rejection in the service worker console.
- `Object.keys(captureSessions)` no longer contains that session.
- Starting a brand-new capture afterwards still works end-to-end.

- [ ] **Step 7: Two captures in a row**

Fire capture A (viewer A opens, completes). Fire capture B (viewer B opens, completes). Expected:
- Both viewer tabs remain usable.
- In viewer A, clicking ZIP produces A's zip; the same for B.
- In viewer A, clicking retry on one of A's rows (force a failure first) still works while B's viewer is idle — they're independent sessions.

- [ ] **Step 8: SW hibernation fallback**

Fire a capture, wait ~10 minutes without interacting with the extension (or explicitly hit "Stop" on the service worker in `chrome://extensions`). Open the still-open viewer and click the sidebar retry button. Expected: sidebar row shows "セッションが失効しました" or the retry silently fails because `captureSessions[sessionId]` is gone. This matches the spec's accepted limitation; just verify it degrades cleanly (no unhandled exception / no stuck spinner).

- [ ] **Step 9: Custom devices**

In the popup, define a custom device list that **does not** include a device named `Desktop` (e.g. `iPhone 15`, `iPad Pro 11`). Fire an all-tabs capture. Expected: sidebar thumbnails still populate (falling through to the first enabled device per `pickThumbDataUrl`'s second rule).

- [ ] **Step 10: ZIP collision**

Open two tabs with the **same** page title (e.g. two Google homepage tabs on the same profile). Fire an all-tabs capture. Export ZIP. Expected: the second file is named `<safeTitle>__2__<device>.png`, not overwritten.

- [ ] **Step 11: Chrome internal tabs**

Open `chrome://extensions` and `chrome://settings` alongside real tabs. Fire all-tabs capture. Expected: `chrome://` tabs are pre-filtered out (they never appear in the session or the sidebar).

- [ ] **Step 12: PDF / HTML export scoping**

In a multi-tab session, select Tab #2 in the sidebar. Click PDF. Expected: the PDF contains only Tab #2's captures. Swap to Tab #1, click HTML. Expected: the HTML contains only Tab #1's captures.

- [ ] **Step 13: Verification commit (optional)**

If any QA steps surfaced small fixes, commit them with focused scoped messages. If everything passes, you're done — no commit needed for this task.

---

## Self-Review Notes

Spec coverage check (done while writing this plan):

| Spec section | Covered by |
|---|---|
| Unified gallery viewer for multi-tab | Tasks 3, 6, 7, 8 |
| Single-tab reuses same path with sidebar collapsed | Task 8 Step 1, Task 7 `.layout.single-tab` |
| Immediate viewer open + skeleton → hydration | Tasks 3, 8, 9 |
| Sidebar row = Desktop thumb + favicon + title | Task 7 CSS, Task 8 `buildSidebarItem` + `pickThumbDataUrl` |
| Per-tab retry button (sidebar + main pane) | Tasks 7, 8 Step 3 (pane-error), Task 9 |
| ZIP DL `<domain>/<safeTitle>__<device>.png` with collision suffixes | Task 10 |
| Failed tabs skipped from ZIP but listed in metadata.json | Task 10 |
| `chrome.tabs.onRemoved` session cleanup | Task 5 |
| SW hibernation as accepted limitation | Task 9 "session_expired" fallback + Task 11 Step 8 |
| Multiple viewer tabs coexist across capture runs | Task 3 (one viewer per session), Task 11 Step 7 |
| Message protocol (sessionInit / sessionUpdate / retryTab) | Tasks 4, 9 |
| `captureSessions` + `captureStore` relationship | Tasks 1, 4 |
| Don't touch popup/manifest | Conventions section |
| jszip already vendored | Conventions section (no new vendor step) |

No placeholders remain; all types and function names cross-reference consistently between tasks. The implementation plan is ready.
