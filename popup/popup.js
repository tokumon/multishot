const captureBtn = document.getElementById('captureBtn');
const fullPageToggle = document.getElementById('fullPageToggle');
const progressEl = document.getElementById('progress');
const progressText = document.getElementById('progressText');
const progressFill = document.getElementById('progressFill');
const statusEl = document.getElementById('status');

let pollInterval = null;

async function init() {
  const state = await chrome.runtime.sendMessage({ type: 'getState' });
  renderState(state);
}

function renderState(state) {
  if (state.status === 'capturing') {
    captureBtn.disabled = true;
    captureBtn.textContent = 'Capturing...';
    progressEl.hidden = false;
    statusEl.hidden = true;
    const { current, total, deviceName } = state.progress;
    progressText.textContent = `Resizing page to capture ${deviceName}... ${current}/${total}`;
    progressFill.style.width = `${(current / total) * 100}%`;
    startPolling();
  } else if (state.status === 'done') {
    captureBtn.disabled = false;
    captureBtn.textContent = 'Capture All';
    progressEl.hidden = true;
    statusEl.hidden = false;
    statusEl.className = 'status success';
    statusEl.innerHTML = 'Done! <a id="viewResultsLink">View Results →</a>';
    document.getElementById('viewResultsLink').addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'openViewer' });
    });
    stopPolling();
  } else if (state.status === 'error') {
    captureBtn.disabled = false;
    captureBtn.textContent = 'Capture All';
    progressEl.hidden = true;
    statusEl.hidden = false;
    statusEl.className = 'status error';
    statusEl.textContent = state.error;
    stopPolling();
  } else {
    captureBtn.disabled = false;
    captureBtn.textContent = 'Capture All';
    progressEl.hidden = true;
    statusEl.hidden = true;
    stopPolling();
  }
}

function startPolling() {
  if (pollInterval) return;
  pollInterval = setInterval(async () => {
    const state = await chrome.runtime.sendMessage({ type: 'getState' });
    renderState(state);
  }, 300);
}

function stopPolling() {
  if (pollInterval) {
    clearInterval(pollInterval);
    pollInterval = null;
  }
}

captureBtn.addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab || !tab.url) {
    statusEl.hidden = false;
    statusEl.className = 'status error';
    statusEl.textContent = 'アクティブなタブが見つかりません';
    return;
  }

  if (tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://') || tab.url.includes('chromewebstore.google.com')) {
    statusEl.hidden = false;
    statusEl.className = 'status error';
    statusEl.textContent = 'このページはキャプチャできません';
    return;
  }

  await chrome.runtime.sendMessage({ type: 'resetState' });

  captureBtn.disabled = true;
  captureBtn.textContent = 'Capturing...';
  progressEl.hidden = false;
  statusEl.hidden = true;

  chrome.runtime.sendMessage({
    type: 'startCapture',
    tabId: tab.id,
    fullPage: fullPageToggle.checked,
  });

  startPolling();
});

init();
