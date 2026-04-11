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
let deviceEnabled = {}; // { "Desktop": true, "Tablet": true, "Mobile": true }

function getDeviceIcon(width) {
  if (width >= 1200) return '🖥';
  if (width >= 600) return '📋';
  return '📱';
}

async function loadDevices() {
  const { devices } = await chrome.runtime.sendMessage({ type: 'getDevices' });
  currentDevices = devices;

  const { deviceEnabledState } = await chrome.storage.local.get('deviceEnabledState');
  deviceEnabled = deviceEnabledState || {};

  // Default: all devices enabled
  for (const d of currentDevices) {
    if (deviceEnabled[d.name] === undefined) {
      deviceEnabled[d.name] = true;
    }
  }

  renderDeviceList();
}

async function saveEnabledState() {
  await chrome.storage.local.set({ deviceEnabledState: deviceEnabled });
}

function getEnabledDeviceNames() {
  return currentDevices.filter(d => deviceEnabled[d.name] !== false).map(d => d.name);
}

function renderDeviceList() {
  deviceListEl.innerHTML = '';
  currentDevices.forEach(d => {
    const row = document.createElement('div');
    row.className = 'device-row';
    if (!deviceEnabled[d.name]) row.classList.add('device-disabled');

    const icon = document.createElement('span');
    icon.className = 'device-icon';
    icon.textContent = getDeviceIcon(d.width);
    row.appendChild(icon);

    const name = document.createElement('span');
    name.className = 'device-name';
    name.textContent = d.name;
    row.appendChild(name);

    const size = document.createElement('span');
    size.className = 'device-size';
    size.textContent = `${d.width}\u00d7${d.height}`;
    row.appendChild(size);

    const toggleLabel = document.createElement('label');
    toggleLabel.className = 'device-toggle';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = deviceEnabled[d.name] !== false;
    checkbox.addEventListener('change', () => {
      deviceEnabled[d.name] = checkbox.checked;
      row.classList.toggle('device-disabled', !checkbox.checked);
      saveEnabledState();
      updateCaptureBtn();
    });
    toggleLabel.appendChild(checkbox);

    const slider = document.createElement('span');
    slider.className = 'device-toggle-slider';
    toggleLabel.appendChild(slider);

    row.appendChild(toggleLabel);
    deviceListEl.appendChild(row);
  });
  updateCaptureBtn();
}

function updateCaptureBtn() {
  const count = getEnabledDeviceNames().length;
  if (count === 0) {
    captureBtn.disabled = true;
    captureBtn.textContent = 'Select devices';
  } else {
    captureBtn.disabled = false;
    captureBtn.textContent = count === currentDevices.length ? 'Capture All' : `Capture (${count})`;
  }
}

function renderPresetList() {
  presetListEl.innerHTML = '';
  currentDevices.forEach((d, i) => {
    const item = document.createElement('div');
    item.className = 'preset-item';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'preset-name';
    nameSpan.textContent = d.name;
    item.appendChild(nameSpan);

    const dims = document.createElement('span');
    dims.className = 'preset-dims';
    dims.textContent = `${d.width}\u00d7${d.height} @${d.deviceScaleFactor}x`;
    item.appendChild(dims);

    const del = document.createElement('button');
    del.className = 'delete-btn';
    del.textContent = '\u00d7';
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
  deviceEnabled[name] = true;
  await chrome.runtime.sendMessage({ type: 'saveDevices', devices: currentDevices });
  await saveEnabledState();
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
  deviceEnabled = {};
  for (const d of currentDevices) deviceEnabled[d.name] = true;
  await saveEnabledState();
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
      deviceEnabled = {};
      for (const d of currentDevices) deviceEnabled[d.name] = true;
      await chrome.runtime.sendMessage({ type: 'saveDevices', devices: currentDevices });
      await saveEnabledState();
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
    updateCaptureBtn();
    progressEl.hidden = true;
    statusEl.hidden = false;
    statusEl.className = 'status success';
    statusEl.innerHTML = 'Done! <a id="viewResultsLink">View Results \u2192</a>';
    document.getElementById('viewResultsLink').addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'openViewer' });
    });
    stopPolling();
  } else if (state.status === 'error') {
    captureBtn.disabled = false;
    updateCaptureBtn();
    progressEl.hidden = true;
    statusEl.hidden = false;
    statusEl.className = 'status error';
    statusEl.textContent = state.error;
    stopPolling();
  } else {
    captureBtn.disabled = false;
    updateCaptureBtn();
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
  const enabledNames = getEnabledDeviceNames();
  if (enabledNames.length === 0) return;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab || !tab.url) {
    statusEl.hidden = false;
    statusEl.className = 'status error';
    statusEl.textContent = '\u30a2\u30af\u30c6\u30a3\u30d6\u306a\u30bf\u30d6\u304c\u898b\u3064\u304b\u308a\u307e\u305b\u3093';
    return;
  }

  if (tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://') || tab.url.includes('chromewebstore.google.com')) {
    statusEl.hidden = false;
    statusEl.className = 'status error';
    statusEl.textContent = '\u3053\u306e\u30da\u30fc\u30b8\u306f\u30ad\u30e3\u30d7\u30c1\u30e3\u3067\u304d\u307e\u305b\u3093';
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
    enabledDevices: enabledNames,
  });

  startPolling();
});

init();
