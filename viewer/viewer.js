// --- Session-based viewer state ---
let session = null;       // { status, meta, tabs: [...] } – mirrors background session
let sessionId = '';
let selectedTabIndex = 0;
let currentModalIndex = -1;

// Material Symbols-style SVG icons (Google style, outlined, 24px)
const ICON_DOWNLOAD = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
const ICON_COPY = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const ICON_CHECK = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
const ICON_ERROR = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
const ICON_CARET = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';

const comparison = document.getElementById('comparison');
const loading = document.getElementById('loading');
const sessionLabel = document.getElementById('sessionLabel');
const sessionProgress = document.getElementById('sessionProgress');
const sidebarList = document.getElementById('sidebarList');
const toolbarActions = document.getElementById('toolbarActions');
const modal = document.getElementById('modal');
const modalImg = document.getElementById('modalImg');
const modalInfo = document.getElementById('modalInfo');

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
  // Idempotent — a later sessionUpdate/listener may call this a second time.
  if (document.querySelector('.session-expired')) return;

  const layout = document.getElementById('layout');
  if (layout) layout.remove();
  const loadingEl = document.getElementById('loading');
  if (loadingEl) loadingEl.remove();
  const div = document.createElement('div');
  div.className = 'session-expired';
  div.textContent = message
    || 'セッションが失効しました。もう一度キャプチャを実行してください。';
  document.body.appendChild(div);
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
  // Close any open modal — currentModalIndex points into the OLD tab's
  // results, so leaving it open would desync the modal from the backing
  // capture on the next arrow-key navigation.
  if (modal.classList.contains('is-open')) closeModal();
  selectedTabIndex = i;
  // Update sidebar selection classes without a full re-render
  const items = sidebarList.querySelectorAll('.sidebar-item');
  items.forEach((el, idx) => el.classList.toggle('is-selected', idx === i));
  renderMainPane();
  updateToolbarButtons();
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

// Close every open .dl-menu anywhere in the DOM. Called before opening
// a new menu and by the document-level click handler.
function closeAllDlMenus() {
  document.querySelectorAll('.dl-menu').forEach(m => { m.hidden = true; });
}

// Toggle a single split-button's menu. Closes every other menu first so
// only one is open at a time.
function toggleDlMenu(splitEl) {
  const menu = splitEl.querySelector('.dl-menu');
  if (!menu) return;
  const willOpen = menu.hidden === true;
  closeAllDlMenus();
  menu.hidden = !willOpen;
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

    // --- Split DL button (PNG main + JPG/WebP dropdown) ---
    const dlSplit = document.createElement('div');
    dlSplit.className = 'dl-split';

    const dlMain = document.createElement('button');
    dlMain.className = 'overlay-btn dl-main';
    dlMain.title = 'Download PNG';
    dlMain.setAttribute('aria-label', `Download ${result.name} screenshot as PNG`);
    dlMain.innerHTML = ICON_DOWNLOAD + '<span class="overlay-btn-label">DL</span>';
    dlMain.addEventListener('click', (e) => {
      e.stopPropagation();
      closeAllDlMenus();
      downloadImageAs(result, 'png');
    });
    dlSplit.appendChild(dlMain);

    const dlCaret = document.createElement('button');
    dlCaret.className = 'overlay-btn dl-caret';
    dlCaret.title = 'Choose format';
    dlCaret.setAttribute('aria-label', 'Choose download format');
    dlCaret.setAttribute('aria-haspopup', 'menu');
    dlCaret.innerHTML = ICON_CARET;
    dlCaret.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleDlMenu(dlSplit);
    });
    dlSplit.appendChild(dlCaret);

    const dlMenu = document.createElement('div');
    dlMenu.className = 'dl-menu';
    dlMenu.hidden = true;
    for (const fmt of ['png', 'jpg', 'webp']) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'dl-menu-item';
      item.dataset.format = fmt;
      item.textContent = fmt.toUpperCase();
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        dlMenu.hidden = true;
        downloadImageAs(result, fmt);
      });
      dlMenu.appendChild(item);
    }
    dlSplit.appendChild(dlMenu);

    overlay.appendChild(dlSplit);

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

function getTimestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

function downloadImage(result) {
  const filename = `${getHostname()}-${result.name.toLowerCase()}-${result.width}x${result.height}-${getTimestamp()}.png`;
  const a = document.createElement('a');
  a.href = result.dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// Client-side conversion for JPG/WebP. PNG short-circuits to downloadImage.
async function downloadImageAs(result, format) {
  if (format === 'png') {
    downloadImage(result);
    return;
  }

  const mime = format === 'jpg' ? 'image/jpeg' : 'image/webp';
  const ext = format;
  const quality = 0.9;

  try {
    const img = new Image();
    img.src = result.dataUrl;
    await img.decode();

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');

    // JPG has no alpha channel — fill a white background so transparent
    // pixels don't come out black.
    if (format === 'jpg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(img, 0, 0);

    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((b) => b ? resolve(b) : reject(new Error('toBlob returned null')), mime, quality);
    });

    const blobUrl = URL.createObjectURL(blob);
    const filename = `${getHostname()}-${result.name.toLowerCase()}-${result.width}x${result.height}-${getTimestamp()}.${ext}`;
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(blobUrl);
  } catch (e) {
    alert(`${format.toUpperCase()} export failed: ${e.message}`);
  }
}

async function copyImage(result, btn) {
  const originalHtml = btn.innerHTML;
  try {
    const response = await fetch(result.dataUrl);
    const blob = await response.blob();
    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': blob }),
    ]);
    btn.innerHTML = ICON_CHECK + '<span class="overlay-btn-label">Copied</span>';
    btn.classList.add('copied');
    setTimeout(() => {
      btn.innerHTML = originalHtml;
      btn.classList.remove('copied');
    }, 1500);
  } catch {
    btn.innerHTML = ICON_ERROR + '<span class="overlay-btn-label">Failed</span>';
    btn.classList.add('failed');
    setTimeout(() => {
      btn.innerHTML = originalHtml;
      btn.classList.remove('failed');
    }, 1500);
  }
}

// --- Export functions ---

function dataUrlToBase64(dataUrl) {
  return dataUrl.split(',')[1];
}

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

async function exportPdf() {
  const btn = document.getElementById('exportPdfBtn');
  btn.textContent = '...';
  btn.disabled = true;

  try {
    const cap = selectedCapture();
    if (!cap || !cap.results) { throw new Error('no capture selected'); }
    const results = cap.results;
    const meta = cap.meta || {};
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const hostname = getHostname();

    const validResults = results.filter(r => r.dataUrl);

    for (let i = 0; i < validResults.length; i++) {
      if (i > 0) doc.addPage();
      const r = validResults[i];

      doc.setFillColor(30, 30, 30);
      doc.rect(0, 0, pageW, pageH, 'F');

      doc.setTextColor(79, 195, 247);
      doc.setFontSize(16);
      doc.text('MultiShot Report', 10, 12);

      doc.setTextColor(153, 153, 153);
      doc.setFontSize(9);
      doc.text(`URL: ${meta.url || 'N/A'}`, 10, 18);
      doc.text(`Date: ${meta.timestamp ? new Date(meta.timestamp).toLocaleString() : 'N/A'}`, 10, 23);
      doc.text(`Device: ${r.name} (${r.width}\u00d7${r.height} @${r.scaleFactor}x)`, 10, 28);
      doc.text(`Page ${i + 1} / ${validResults.length}`, pageW - 30, 12);

      const imgData = r.dataUrl;
      const aspectRatio = r.width / r.height;
      const maxW = pageW - 20;
      const maxH = pageH - 38;

      let imgW, imgH;
      if (aspectRatio > maxW / maxH) {
        imgW = maxW;
        imgH = maxW / aspectRatio;
      } else {
        imgH = maxH;
        imgW = maxH * aspectRatio;
      }

      const x = (pageW - imgW) / 2;
      doc.addImage(imgData, 'PNG', x, 33, imgW, imgH);
    }

    doc.save(`${hostname}-multishot-${getTimestamp()}.pdf`);
  } catch (e) {
    alert('PDF export failed: ' + e.message);
  }

  btn.textContent = 'PDF';
  btn.disabled = false;
  updateToolbarButtons();
}

function exportHtml() {
  const btn = document.getElementById('exportHtmlBtn');
  btn.textContent = '...';
  btn.disabled = true;

  try {
    const cap = selectedCapture();
    if (!cap || !cap.results) { throw new Error('no capture selected'); }
    const results = cap.results;
    const meta = cap.meta || {};
    const hostname = getHostname();
    const validResults = results.filter(r => r.dataUrl);

    const deviceCards = validResults.map(r => `
      <div style="flex:1;min-width:300px;">
        <h3 style="color:#4fc3f7;margin-bottom:8px;">${r.name} <span style="color:#666;font-size:12px;">${r.width}\u00d7${r.height} @${r.scaleFactor}x</span></h3>
        <img src="${r.dataUrl}" style="width:100%;border:1px solid #333;border-radius:4px;" alt="${r.name}">
      </div>
    `).join('\n');

    const html = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<title>MultiShot Report - ${hostname}</title>
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { background:#1a1a1a; color:#e0e0e0; font-family:system-ui,sans-serif; padding:24px; }
  .header { margin-bottom:24px; border-bottom:1px solid #333; padding-bottom:16px; }
  .header h1 { color:#4fc3f7; font-size:20px; margin-bottom:8px; }
  .header p { color:#999; font-size:12px; font-family:monospace; }
  .grid { display:flex; gap:24px; flex-wrap:wrap; }
</style>
</head>
<body>
<div class="header">
  <h1>MultiShot Report</h1>
  <p>URL: ${meta.url || 'N/A'}</p>
  <p>Date: ${meta.timestamp ? new Date(meta.timestamp).toLocaleString() : 'N/A'}</p>
  <p>Full Page: ${meta.fullPage ? 'Yes' : 'No'}</p>
</div>
<div class="grid">
${deviceCards}
</div>
</body>
</html>`;

    const blob = new Blob([html], { type: 'text/html' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${hostname}-multishot-${getTimestamp()}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(a.href);
  } catch (e) {
    alert('HTML export failed: ' + e.message);
  }

  btn.textContent = 'HTML';
  btn.disabled = false;
  updateToolbarButtons();
}

// --- Modal ---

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

function closeModal() {
  modal.classList.remove('is-open');
  document.body.style.overflow = '';
  currentModalIndex = -1;
  modalImg.src = '';
}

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

// Clicking anywhere in the modal except the image or a button closes it.
// The close/prev/next button handlers below stopPropagation so their own
// clicks don't also fire this handler.
modal.addEventListener('click', (e) => {
  if (e.target === modalImg) return;
  if (e.target.closest('.modal-close, .modal-prev, .modal-next')) return;
  if (e.target.closest('#modalInfo')) return;
  closeModal();
});
modal.querySelector('.modal-close').addEventListener('click', (e) => {
  e.stopPropagation();
  closeModal();
});
modal.querySelector('.modal-prev').addEventListener('click', (e) => {
  e.stopPropagation();
  navigateModal(-1);
});
modal.querySelector('.modal-next').addEventListener('click', (e) => {
  e.stopPropagation();
  navigateModal(1);
});

document.addEventListener('keydown', (e) => {
  if (!modal.classList.contains('is-open')) return;
  if (e.key === 'Escape') closeModal();
  if (e.key === 'ArrowLeft') navigateModal(-1);
  if (e.key === 'ArrowRight') navigateModal(1);
});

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

// --- Floating progress pill (driven by captureProgress broadcasts) ---

const progressPill = document.getElementById('progressPill');
const progressPillSite = document.getElementById('progressPillSite');
const progressPillDevice = document.getElementById('progressPillDevice');
const progressPillStep = document.getElementById('progressPillStep');
const progressPillElapsed = document.getElementById('progressPillElapsed');

function showProgressPill(msg) {
  if (!progressPill) return;
  const siteLabel = session && session.tabs[msg.tabIndex]
    ? (session.tabs[msg.tabIndex].title || msg.siteName || 'capturing')
    : (msg.siteName || 'capturing');
  progressPillSite.textContent = `${siteLabel} (${msg.tabIndex + 1}/${session ? session.tabs.length : '?'})`;
  progressPillDevice.textContent = `${msg.deviceName} ${msg.deviceIdx}/${msg.deviceCount}`;
  progressPillStep.textContent = msg.step || '';
  progressPillElapsed.textContent = `${msg.elapsed}s`;
  progressPill.hidden = false;
}

function hideProgressPill() {
  if (progressPill) progressPill.hidden = true;
}

chrome.runtime.onMessage.addListener((msg) => {
  if (!session || !msg) return;

  if (msg.type === 'sessionUpdate') {
    if (msg.sessionId !== sessionId) return;
    applyTabPatch(msg.tabIndex, msg.patch || {});
    const patch = msg.patch || {};
    if (patch.status === 'done' && patch.captureId) {
      hydrateTabCapture(msg.tabIndex);
    }
    return;
  }

  if (msg.type === 'captureProgress') {
    if (msg.sessionId !== sessionId) return;
    if (msg.done) {
      hideProgressPill();
    } else {
      showProgressPill(msg);
    }
    return;
  }
});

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

function handleRetryTab(tabIndex) {
  const tab = session.tabs[tabIndex];
  if (!tab) return;
  // Optimistic local update — background will broadcast the same thing,
  // but reflecting it immediately avoids a flicker. We also clear `capture`
  // so hydrateTabCapture doesn't short-circuit on stale data when the
  // retry completes.
  applyTabPatch(tabIndex, {
    status: 'capturing', error: null, captureId: null, capture: null,
  });
  chrome.runtime.sendMessage({ type: 'retryTab', sessionId, tabIndex });
}

// --- Toolbar actions ---

document.getElementById('downloadAllBtn').addEventListener('click', downloadZip);
document.getElementById('exportPdfBtn').addEventListener('click', exportPdf);
document.getElementById('exportHtmlBtn').addEventListener('click', exportHtml);

// Close any open DL format menu when the user clicks outside of it.
document.addEventListener('click', (e) => {
  if (e.target.closest('.dl-split')) return;
  closeAllDlMenus();
});

// Also close on ESC.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeAllDlMenus();
});

init();
