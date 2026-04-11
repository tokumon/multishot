const captureBtn = document.getElementById('captureBtn');
const fullPageToggle = document.getElementById('fullPageToggle');
const progressEl = document.getElementById('progress');
const progressText = document.getElementById('progressText');
const progressFill = document.getElementById('progressFill');
const statusEl = document.getElementById('status');
const deviceListEl = document.getElementById('deviceList');
const mainView = document.getElementById('mainView');
const settingsView = document.getElementById('settingsView');
const settingsBtn = document.getElementById('settingsBtn');
const backBtn = document.getElementById('backBtn');
const presetListEl = document.getElementById('presetList');
const addPresetBtn = document.getElementById('addPresetBtn');
const resetPresetsBtn = document.getElementById('resetPresetsBtn');
const exportBtn = document.getElementById('exportBtn');
const importBtn = document.getElementById('importBtn');
const importFile = document.getElementById('importFile');

let pollInterval = null;
let currentDevices = [];

function getDeviceIcon(width) {
  if (width >= 1200) return '🖥';
  if (width >= 600) return '📋';
  return '📱';
}

async function loadDevices() {
  const { devices } = await chrome.runtime.sendMessage({ type: 'getDevices' });
  currentDevices = devices;
  renderDeviceList();
}

function renderDeviceList() {
  deviceListEl.innerHTML = '';
  currentDevices.forEach(d => {
    const row = document.createElement('div');
    row.className = 'device-row';
    row.innerHTML = `
      <span class="device-icon">${getDeviceIcon(d.width)}</span>
      <span class="device-name">${d.name}</span>
      <span class="device-size">${d.width}×${d.height}</span>
      <span class="device-scale">@${d.deviceScaleFactor}x</span>
    `;
    deviceListEl.appendChild(row);
  });
}

function renderPresetList() {
  presetListEl.innerHTML = '';
  currentDevices.forEach((d, i) => {
    const item = document.createElement('div');
    item.className = 'preset-item';
    item.innerHTML = `
      <span class="preset-name">${d.name}</span>
      <span class="preset-dims">${d.width}×${d.height} @${d.deviceScaleFactor}x</span>
    `;
    const del = document.createElement('button');
    del.className = 'delete-btn';
    del.textContent = '×';
    del.title = 'Remove';
    del.addEventListener('click', () => removePreset(i));
    item.appendChild(del);
    presetListEl.appendChild(item);
  });
}

async function removePreset(index) {
  currentDevices.splice(index, 1);
  await chrome.runtime.sendMessage({ type: 'saveDevices', devices: currentDevices });
  renderPresetList();
  renderDeviceList();
}

async function addPreset() {
  const name = document.getElementById('newName').value.trim();
  const width = parseInt(document.getElementById('newWidth').value);
  const height = parseInt(document.getElementById('newHeight').value);
  const scale = parseInt(document.getElementById('newScale').value) || 1;

  if (!name || !width || !height) return;

  currentDevices.push({ name, width, height, deviceScaleFactor: Math.min(3, Math.max(1, scale)) });
  await chrome.runtime.sendMessage({ type: 'saveDevices', devices: currentDevices });
  renderPresetList();
  renderDeviceList();

  document.getElementById('newName').value = '';
  document.getElementById('newWidth').value = '';
  document.getElementById('newHeight').value = '';
  document.getElementById('newScale').value = '';
}

async function resetPresets() {
  const { devices } = await chrome.runtime.sendMessage({ type: 'resetDevices' });
  currentDevices = devices;
  renderPresetList();
  renderDeviceList();
}

function exportPresets() {
  const json = JSON.stringify(currentDevices, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'multishot-presets.json';
  a.click();
  URL.revokeObjectURL(url);
}

function importPresets(file) {
  const reader = new FileReader();
  reader.onload = async (e) => {
    try {
      const devices = JSON.parse(e.target.result);
      if (!Array.isArray(devices) || devices.length === 0) throw new Error('Invalid');
      for (const d of devices) {
        if (!d.name || !d.width || !d.height) throw new Error('Invalid device');
      }
      currentDevices = devices.map(d => ({
        name: String(d.name),
        width: Number(d.width),
        height: Number(d.height),
        deviceScaleFactor: Number(d.deviceScaleFactor) || 1,
      }));
      await chrome.runtime.sendMessage({ type: 'saveDevices', devices: currentDevices });
      renderPresetList();
      renderDeviceList();
    } catch {
      alert('Invalid preset file');
    }
  };
  reader.readAsText(file);
}

settingsBtn.addEventListener('click', () => {
  mainView.hidden = true;
  settingsView.hidden = false;
  renderPresetList();
});

backBtn.addEventListener('click', () => {
  settingsView.hidden = true;
  mainView.hidden = false;
});

addPresetBtn.addEventListener('click', addPreset);
resetPresetsBtn.addEventListener('click', resetPresets);
exportBtn.addEventListener('click', exportPresets);
importBtn.addEventListener('click', () => importFile.click());
importFile.addEventListener('change', (e) => {
  if (e.target.files[0]) importPresets(e.target.files[0]);
  e.target.value = '';
});

async function init() {
  await loadDevices();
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
