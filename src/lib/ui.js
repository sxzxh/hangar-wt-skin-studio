import { icon, hydrateIcons } from './icons.js';

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function raf() {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

export function formatNumber(value) {
  if (!Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('en-US').format(Math.round(value));
}

export function formatCompact(value) {
  if (!Number.isFinite(value)) return '—';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 10000 ? 0 : 1)}K`;
  return String(Math.round(value));
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

export function hexToRgb(hex) {
  let value = String(hex || '').replace('#', '').trim();
  if (value.length === 3) value = value.split('').map((char) => char + char).join('');
  const parsed = Number.parseInt(value, 16);
  if (!Number.isFinite(parsed) || value.length !== 6) return { r: 0, g: 0, b: 0 };
  return { r: (parsed >> 16) & 255, g: (parsed >> 8) & 255, b: parsed & 255 };
}

export function rgbToHex(r, g, b) {
  return `#${[r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('')}`;
}

export function normalizeHex(value, fallback = '#6d7759') {
  let text = String(value || '').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(text)) {
    text = text.split('').map((char) => char + char).join('');
  }
  return /^[0-9a-fA-F]{6}$/.test(text) ? `#${text.toLowerCase()}` : fallback;
}

export function mixColors(a, b, amount = 0.5) {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  const t = clamp(amount, 0, 1);
  return rgbToHex(lerp(ca.r, cb.r, t), lerp(ca.g, cb.g, t), lerp(ca.b, cb.b, t));
}

export function slugify(value, fallback = 'warpaint') {
  const slug = String(value || '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/[^\w.\-]+/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
  return slug || fallback;
}

export function fileExtension(name) {
  const match = /\.([a-z0-9]+)$/i.exec(String(name || ''));
  return match ? match[1].toLowerCase() : '';
}

export function baseName(path) {
  const clean = String(path || '').replace(/\\/g, '/');
  return clean.split('/').pop() || clean;
}

export function stripExtension(name) {
  return String(name || '').replace(/\.[^.]+$/, '');
}

export function isImageFile(file) {
  return (
    file &&
    (file.type?.startsWith('image/') ||
      /\.(png|jpe?g|webp|avif|gif|bmp|svg)$/i.test(file.name || ''))
  );
}

export function isModelFile(file) {
  return /\.(stl|obj|gltf|glb)$/i.test(file?.name || '');
}

/** Set an input range's CSS fill state. */
export function updateRangeFill(input) {
  if (!input) return;
  const min = Number(input.min) || 0;
  const max = Number(input.max) || 100;
  const value = Number(input.value) || 0;
  const pct = max === min ? 0 : ((value - min) / (max - min)) * 100;
  input.style.setProperty('--fill', `${clamp(pct, 0, 100)}%`);
}

/** Toast messages inside the viewport. */
export class Toasts {
  constructor(container) {
    this.container = container;
  }

  show(message, type = 'info', duration = 2900) {
    if (!this.container) return;
    const toast = document.createElement('div');
    toast.className = `toast${type === 'error' ? ' is-error' : type === 'success' ? ' is-success' : ''}`;
    const iconName =
      type === 'error' ? 'info' : type === 'success' ? 'check' : type === 'loading' ? 'sparkles' : 'info';
    toast.innerHTML = `<span class="toast-icon">${icon(iconName, 13)}</span><span>${escapeHtml(message)}</span>`;
    this.container.appendChild(toast);
    const remove = () => {
      toast.classList.add('is-leaving');
      setTimeout(() => toast.remove(), 220);
    };
    const timer = setTimeout(remove, duration);
    toast.addEventListener('click', () => {
      clearTimeout(timer);
      remove();
    });
    if (this.container.children.length > 4) {
      this.container.firstElementChild?.remove();
    }
    return toast;
  }

  error(message, duration = 4200) {
    return this.show(message, 'error', duration);
  }

  success(message, duration = 2800) {
    return this.show(message, 'success', duration);
  }
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/** Open/close HTML dialogs with focus handling. */
export function openDialog(dialog) {
  if (!dialog) return;
  if (typeof dialog.showModal === 'function') {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute('open', '');
  }
}

export function closeDialog(dialog) {
  if (!dialog) return;
  if (typeof dialog.close === 'function') {
    if (dialog.open) dialog.close();
  } else {
    dialog.removeAttribute('open');
  }
}

export function bindDialogClosers(root = document) {
  root.querySelectorAll('[data-close-dialog]').forEach((button) => {
    button.addEventListener('click', () => {
      const dialog = document.getElementById(button.dataset.closeDialog);
      if (dialog?.dataset.busy === 'true') return;
      closeDialog(dialog);
    });
  });
  root.querySelectorAll('dialog.modal').forEach((dialog) => {
    dialog.addEventListener('cancel', (event) => {
      if (dialog.dataset.busy === 'true') event.preventDefault();
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog && dialog.dataset.busy !== 'true') closeDialog(dialog);
    });
  });
}

/** Debounce helper. */
export function debounce(fn, delay = 120) {
  let timer = 0;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

/** Trigger a browser download; in Electron the preload save API is preferred. */
export async function saveFile({ filename, blob, data, mime = 'application/octet-stream', filters }) {
  let payload = data;
  if (!payload && blob) payload = await blob.arrayBuffer();
  if (window.desktop?.saveFile) {
    const result = await window.desktop.saveFile({
      defaultPath: filename,
      data: payload,
      mime,
      filters: filters || [],
    });
    if (result?.error) throw new Error(result.error);
    return result;
  }
  const blobToSave = blob || new Blob([payload], { type: mime });
  const url = URL.createObjectURL(blobToSave);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return { saved: true, path: filename };
}

export function revealToastForSave(result, filename) {
  if (result?.canceled || result?.saved === false) return null;
  return result?.path ? `已保存：${result.path}` : `已保存：${filename}`;
}

/** Fill a select element with options. */
export function populateSelect(select, options, value) {
  if (!select) return;
  select.innerHTML = options
    .map(([optionValue, label]) => `<option value="${optionValue}">${escapeHtml(label)}</option>`)
    .join('');
  if (value !== undefined) select.value = value;
}

export function dataUrlToBlob(dataUrl) {
  const [header, encoded] = String(dataUrl).split(',');
  const mimeMatch = /data:([^;]+)/.exec(header || '');
  const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
  const binary = atob(encoded || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片解码失败'));
    image.src = src;
  });
}

/** Hydrate existing icon placeholders and any dynamic content under root. */
export function hydrate(root = document) {
  hydrateIcons(root);
}
