document.addEventListener('DOMContentLoaded', main);

function main() {

const ids = ['captureBtn','fullPageToggle','deviceList','mainView','settingsView','settingsBtn','backBtn','presetList','addPresetBtn','resetPresetsBtn'];
for (const id of ids) {
  if (!document.getElementById(id)) console.error('MultiShot: missing element #' + id);
}
const captureBtn = document.getElementById('captureBtn');
const fullPageToggle = document.getElementById('fullPageToggle');
const deviceListEl = document.getElementById('deviceList');
const mainView = document.getElementById('mainView');
const settingsView = document.getElementById('settingsView');
const settingsBtn = document.getElementById('settingsBtn');
const backBtn = document.getElementById('backBtn');
const presetListEl = document.getElementById('presetList');
const addPresetBtn = document.getElementById('addPresetBtn');
const resetPresetsBtn = document.getElementById('resetPresetsBtn');
if (!settingsBtn || !backBtn || !addPresetBtn || !resetPresetsBtn || !captureBtn) {
  console.error('MultiShot: critical elements missing, aborting');
  return;
}

let pollInterval = null;
let currentDevices = [];
let deviceEnabled = {};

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
  if (captureBtn.dataset.capturing === 'true') return;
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

settingsBtn.addEventListener('click', () => {
  mainView.hidden = true;
  settingsView.classList.add('is-open');
  renderPresetList();
});

backBtn.addEventListener('click', () => {
  settingsView.classList.remove('is-open');
  mainView.hidden = false;
});

addPresetBtn.addEventListener('click', addPreset);
resetPresetsBtn.addEventListener('click', resetPresets);

async function init() {
  await loadDevices();
  const state = await chrome.runtime.sendMessage({ type: 'getState' });
  if (state.status === 'capturing') {
    captureBtn.disabled = true;
    captureBtn.textContent = 'Capturing...';
    captureBtn.dataset.capturing = 'true';
    startPolling();
  }
}

function startPolling() {
  if (pollInterval) return;
  pollInterval = setInterval(async () => {
    const state = await chrome.runtime.sendMessage({ type: 'getState' });
    if (state.status !== 'capturing') {
      stopPolling();
      captureBtn.dataset.capturing = '';
      updateCaptureBtn();
    }
  }, 500);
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

  if (!tab || !tab.url) return;

  if (tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://') || tab.url.includes('chromewebstore.google.com')) {
    captureBtn.textContent = 'Not available';
    setTimeout(() => updateCaptureBtn(), 1500);
    return;
  }

  await chrome.runtime.sendMessage({ type: 'resetState' });

  captureBtn.disabled = true;
  captureBtn.textContent = 'Capturing...';
  captureBtn.dataset.capturing = 'true';

  chrome.runtime.sendMessage({
    type: 'startCapture',
    tabId: tab.id,
    fullPage: fullPageToggle.checked,
    enabledDevices: enabledNames,
  });

  startPolling();
});

init();

} // end main
