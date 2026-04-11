let results = [];
let currentModalIndex = -1;

const comparison = document.getElementById('comparison');
const loading = document.getElementById('loading');
const capturedUrl = document.getElementById('capturedUrl');
const capturedTime = document.getElementById('capturedTime');
const modal = document.getElementById('modal');
const modalImg = document.getElementById('modalImg');
const modalInfo = document.getElementById('modalInfo');

async function init() {
  try {
    const response = await chrome.runtime.sendMessage({ type: 'viewerReady' });

    if (!response || !response.results || response.results.length === 0) {
      showError('No captures available. Try capturing again.');
      return;
    }

    results = response.results;
    const meta = response.meta || {};

    capturedUrl.textContent = meta.url || '';
    capturedTime.textContent = meta.timestamp
      ? new Date(meta.timestamp).toLocaleString()
      : '';

    renderComparison();
  } catch (e) {
    showError(`Failed to load screenshots: ${e.message}`);
  }
}

function showError(message) {
  loading.innerHTML = `<p class="loading-error">${message}</p>`;
}

function renderComparison() {
  loading.remove();

  const columnsDiv = document.createElement('div');
  columnsDiv.className = 'columns';

  results.forEach((result, index) => {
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
      img.addEventListener('load', () => {
        wrapper.dataset.loaded = 'true';
      });
      img.addEventListener('error', () => {
        wrapper.innerHTML = '<div class="screenshot-error">Image failed to load</div>';
      });
      wrapper.appendChild(img);

      wrapper.addEventListener('click', () => openModal(index));
      wrapper.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openModal(index);
        }
      });

      col.appendChild(wrapper);

      const actions = document.createElement('div');
      actions.className = 'actions';

      const dlBtn = document.createElement('button');
      dlBtn.className = 'action-btn';
      dlBtn.textContent = 'Download';
      dlBtn.setAttribute('aria-label', `Download ${result.name} screenshot`);
      dlBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        downloadImage(result);
      });
      actions.appendChild(dlBtn);

      const copyBtn = document.createElement('button');
      copyBtn.className = 'action-btn';
      copyBtn.textContent = 'Copy';
      copyBtn.setAttribute('aria-label', `Copy ${result.name} screenshot to clipboard`);
      copyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        copyImage(result, copyBtn);
      });
      actions.appendChild(copyBtn);

      col.appendChild(actions);
    } else {
      const errorDiv = document.createElement('div');
      errorDiv.className = 'screenshot-error';
      errorDiv.textContent = result.error || 'Failed to capture';
      col.appendChild(errorDiv);
    }

    columnsDiv.appendChild(col);
  });

  comparison.appendChild(columnsDiv);
}

function downloadImage(result) {
  let hostname = 'screenshot';
  try {
    if (capturedUrl.textContent) {
      hostname = new URL(capturedUrl.textContent).hostname;
    }
  } catch {}

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filename = `${hostname}-${result.name.toLowerCase()}-${result.width}x${result.height}-${timestamp}.png`;

  const a = document.createElement('a');
  a.href = result.dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function copyImage(result, btn) {
  try {
    const response = await fetch(result.dataUrl);
    const blob = await response.blob();
    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': blob }),
    ]);
    btn.textContent = 'Copied!';
    btn.classList.add('copied');
    setTimeout(() => {
      btn.textContent = 'Copy';
      btn.classList.remove('copied');
    }, 2000);
  } catch (e) {
    btn.textContent = 'Copy failed';
    setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
  }
}

function openModal(index) {
  currentModalIndex = index;
  const result = results[index];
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
  const validIndices = results
    .map((r, i) => r.dataUrl ? i : -1)
    .filter(i => i >= 0);

  const currentPos = validIndices.indexOf(currentModalIndex);
  if (currentPos < 0) return;

  const nextPos = (currentPos + direction + validIndices.length) % validIndices.length;
  openModal(validIndices[nextPos]);
}

modal.querySelector('.modal-backdrop').addEventListener('click', closeModal);
modal.querySelector('.modal-close').addEventListener('click', closeModal);
modal.querySelector('.modal-prev').addEventListener('click', () => navigateModal(-1));
modal.querySelector('.modal-next').addEventListener('click', () => navigateModal(1));

document.addEventListener('keydown', (e) => {
  if (!modal.classList.contains('is-open')) return;
  if (e.key === 'Escape') closeModal();
  if (e.key === 'ArrowLeft') navigateModal(-1);
  if (e.key === 'ArrowRight') navigateModal(1);
});

init();
