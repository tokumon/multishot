document.addEventListener('DOMContentLoaded', main);

function main() {

const ids = ['captureFullBtn','captureVisibleBtn','captureAllTabsBtn','deviceList','mainView','settingsView','settingsBtn','backBtn','presetList','addPresetBtn','resetPresetsBtn'];
for (const id of ids) {
  if (!document.getElementById(id)) console.error('MultiShot: missing element #' + id);
}
const captureFullBtn = document.getElementById('captureFullBtn');
const captureVisibleBtn = document.getElementById('captureVisibleBtn');
const captureAllTabsBtn = document.getElementById('captureAllTabsBtn');
const captureBtns = [captureFullBtn, captureVisibleBtn, captureAllTabsBtn];
const deviceListEl = document.getElementById('deviceList');
const mainView = document.getElementById('mainView');
const settingsView = document.getElementById('settingsView');
const settingsBtn = document.getElementById('settingsBtn');
const backBtn = document.getElementById('backBtn');
const presetListEl = document.getElementById('presetList');
const addPresetBtn = document.getElementById('addPresetBtn');
const resetPresetsBtn = document.getElementById('resetPresetsBtn');
if (!settingsBtn || !backBtn || !addPresetBtn || !resetPresetsBtn || !captureFullBtn) {
  console.error('MultiShot: critical elements missing, aborting');
  return;
}

const BTN_DEFAULT_LABELS = {
  full: 'フルページをキャプチャ',
  visible: '表示部分をキャプチャ',
  allTabs: 'すべてのタブをキャプチャ',
};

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
      updateCaptureBtns();
    });
    toggleLabel.appendChild(checkbox);

    const slider = document.createElement('span');
    slider.className = 'device-toggle-slider';
    toggleLabel.appendChild(slider);

    row.appendChild(toggleLabel);
    deviceListEl.appendChild(row);
  });
  updateCaptureBtns();
}

function updateCaptureBtns() {
  const count = getEnabledDeviceNames().length;
  const capturing = captureFullBtn.dataset.capturing === 'true';
  if (capturing) return;

  for (const btn of captureBtns) {
    btn.disabled = count === 0;
    const mode = btn.dataset.mode;
    if (count === 0) {
      btn.textContent = 'デバイスを選択してください';
    } else {
      btn.textContent = BTN_DEFAULT_LABELS[mode];
    }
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
    setCapturing(true);
    startPolling();
  }
}

function setCapturing(isCapturing) {
  for (const btn of captureBtns) {
    btn.disabled = isCapturing;
    if (isCapturing) {
      btn.dataset.capturing = 'true';
      btn.textContent = btn === captureFullBtn ? 'キャプチャ中...' : BTN_DEFAULT_LABELS[btn.dataset.mode];
    } else {
      btn.dataset.capturing = '';
    }
  }
  if (!isCapturing) updateCaptureBtns();
}

function startPolling() {
  if (pollInterval) return;
  pollInterval = setInterval(async () => {
    const state = await chrome.runtime.sendMessage({ type: 'getState' });
    if (state.status !== 'capturing') {
      stopPolling();
      setCapturing(false);
    }
  }, 500);
}

function stopPolling() {
  if (pollInterval) {
    clearInterval(pollInterval);
    pollInterval = null;
  }
}

async function handleCapture(mode) {
  const enabledNames = getEnabledDeviceNames();
  if (enabledNames.length === 0) return;

  if (mode === 'allTabs') {
    // Capture every tab in the current window
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const validTabs = tabs.filter(t => t.url && !t.url.startsWith('chrome://') && !t.url.startsWith('chrome-extension://') && !t.url.includes('chromewebstore.google.com'));

    if (validTabs.length === 0) {
      captureAllTabsBtn.textContent = 'キャプチャ可能なタブなし';
      setTimeout(() => updateCaptureBtns(), 1500);
      return;
    }

    await chrome.runtime.sendMessage({ type: 'resetState' });
    setCapturing(true);

    chrome.runtime.sendMessage({
      type: 'startCaptureAllTabs',
      tabIds: validTabs.map(t => t.id),
      enabledDevices: enabledNames,
    });
    startPolling();
    return;
  }

  // Single tab capture (full or visible)
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url) return;

  if (tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://') || tab.url.includes('chromewebstore.google.com')) {
    const btn = mode === 'full' ? captureFullBtn : captureVisibleBtn;
    btn.textContent = 'このページはキャプチャできません';
    setTimeout(() => updateCaptureBtns(), 1500);
    return;
  }

  await chrome.runtime.sendMessage({ type: 'resetState' });
  setCapturing(true);

  chrome.runtime.sendMessage({
    type: 'startCapture',
    tabId: tab.id,
    fullPage: mode === 'full',
    enabledDevices: enabledNames,
  });
  startPolling();
}

captureFullBtn.addEventListener('click', () => handleCapture('full'));
captureVisibleBtn.addEventListener('click', () => handleCapture('visible'));
captureAllTabsBtn.addEventListener('click', () => handleCapture('allTabs'));

init();

} // end main
