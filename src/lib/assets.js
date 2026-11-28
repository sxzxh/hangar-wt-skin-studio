import { baseName, formatBytes, loadImage, stripExtension, escapeHtml } from './ui.js';

const DB_NAME = 'hangar-wt-skin-studio';
const DB_VERSION = 1;
const STORE = 'image-assets';

function svgDataUrl(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace(/\s{2,}/g, ' ').trim())}`;
}

function starPoints(cx, cy, outer, inner, rotation = -Math.PI / 2) {
  const points = [];
  for (let i = 0; i < 10; i += 1) {
    const radius = i % 2 === 0 ? outer : inner;
    const angle = rotation + (i * Math.PI) / 5;
    points.push([cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius]);
  }
  return points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
}

function builtInAssets() {
  const soviStar = svgDataUrl(`
    <svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
      <polygon points="${starPoints(256, 256, 226, 91)}" fill="#b4382c" stroke="#ece1c8" stroke-width="13" stroke-linejoin="round"/>
      <polygon points="${starPoints(256, 256, 190, 77)}" fill="none" stroke="#8d2820" stroke-width="4" opacity=".56"/>
      <path d="M150 197c46-24 97-34 153-26" fill="none" stroke="#d05a4d" stroke-width="6" opacity=".35"/>
    </svg>
  `);

  const usStar = svgDataUrl(`
    <svg xmlns="http://www.w3.org/2000/svg" width="512" height="300" viewBox="0 0 512 300">
      <rect x="9" y="105" width="494" height="90" fill="#e8e2d2" stroke="#1c2d4b" stroke-width="8"/>
      <rect x="9" y="105" width="494" height="90" fill="none" stroke="#1c2d4b" stroke-width="4"/>
      <rect x="143" y="104" width="226" height="92" fill="#203d65"/>
      <circle cx="256" cy="150" r="147" fill="#e9e3d4" stroke="#203d65" stroke-width="10"/>
      <circle cx="256" cy="150" r="137" fill="#203d65"/>
      <polygon points="${starPoints(256, 150, 107, 43)}" fill="#f0ebdd"/>
    </svg>
  `);

  const rafRoundel = svgDataUrl(`
    <svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
      <circle cx="256" cy="256" r="229" fill="#18345b" stroke="#10243f" stroke-width="3"/>
      <circle cx="256" cy="256" r="160" fill="#e9e3d3"/>
      <circle cx="256" cy="256" r="89" fill="#b2392d"/>
      <circle cx="256" cy="256" r="229" fill="none" stroke="#0a1628" stroke-width="5" opacity=".5"/>
      <path d="M81 151c42-37 95-57 154-62M373 403c-41 20-78 29-120 29" fill="none" stroke="#486389" stroke-width="7" opacity=".28"/>
    </svg>
  `);

  const killMarks = svgDataUrl(`
    <svg xmlns="http://www.w3.org/2000/svg" width="512" height="260" viewBox="0 0 512 260">
      <g fill="#20221d" stroke="#e7ddc8" stroke-width="2.4" stroke-linejoin="round">
        ${[0, 1, 2, 3, 4].map((i) => {
          const x = 25 + i * 95;
          return `<g transform="translate(${x} 22)">
            <path d="M8 42h17V26h10v-6h29v6h12v16h28v12H8z"/>
            <path d="M34 26h35v-8H34z"/>
            <path d="M69 29h17v4H69z"/>
            <circle cx="22" cy="56" r="8"/><circle cx="47" cy="56" r="8"/><circle cx="70" cy="56" r="8"/>
          </g>`;
        }).join('')}
        ${[0, 1, 2, 3, 4].map((i) => {
          const x = 25 + i * 95;
          return `<g transform="translate(${x} 142)">
            <path d="M8 42h17V26h10v-6h29v6h12v16h28v12H8z"/>
            <path d="M34 26h35v-8H34z"/>
            <path d="M69 29h17v4H69z"/>
            <circle cx="22" cy="56" r="8"/><circle cx="47" cy="56" r="8"/><circle cx="70" cy="56" r="8"/>
          </g>`;
        }).join('')}
      </g>
      <g fill="#e7ddc8" font-family="Arial Narrow, sans-serif" font-size="18" font-weight="700" letter-spacing="3">
        <text x="27" y="238">KILL MARKS</text>
        <text x="405" y="238" fill="#b4382c">× 10</text>
      </g>
    </svg>
  `);

  const hazardStripes = svgDataUrl(`
    <svg xmlns="http://www.w3.org/2000/svg" width="512" height="172" viewBox="0 0 512 172">
      <defs>
        <pattern id="hazard" width="70" height="70" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="70" height="70" fill="#d1a33c"/>
          <rect width="35" height="70" fill="#22221c"/>
        </pattern>
      </defs>
      <path d="M16 17h480l-13 138H29z" fill="url(#hazard)" stroke="#12130f" stroke-width="7"/>
      <path d="M16 17h480l-13 138H29z" fill="none" stroke="#e3d9c3" stroke-width="2" opacity=".55"/>
      <path d="M38 137h111M219 137h82M366 137h105" stroke="#e8dfca" stroke-width="3" opacity=".3"/>
    </svg>
  `);

  const serial = svgDataUrl(`
    <svg xmlns="http://www.w3.org/2000/svg" width="512" height="210" viewBox="0 0 512 210">
      <path d="M23 26h466M23 186h466" stroke="#ded4bd" stroke-width="2" opacity=".56"/>
      <text x="256" y="151" text-anchor="middle" fill="#e9e1d0" stroke="#1b1d18" stroke-width="3" paint-order="stroke"
        font-family="Arial Narrow, Bahnschrift Condensed, sans-serif" font-size="144" font-weight="700" letter-spacing="10">204</text>
      <text x="30" y="52" fill="#b4382c" font-family="Arial Narrow, sans-serif" font-size="18" font-weight="700" letter-spacing="4">TACTICAL NUMBER</text>
      <path d="M383 45l5-15 5 15 15 5-15 5-5 15-5-15-15-5z" fill="#b4382c"/>
    </svg>
  `);

  const noStep = svgDataUrl(`
    <svg xmlns="http://www.w3.org/2000/svg" width="512" height="170" viewBox="0 0 512 170">
      <path d="M16 25h480M16 145h480" stroke="#e7ddc7" stroke-width="3"/>
      <text x="256" y="116" text-anchor="middle" fill="#eee7d8" stroke="#1b1d19" stroke-width="2" paint-order="stroke"
        font-family="Arial Narrow, Bahnschrift Condensed, sans-serif" font-size="96" font-weight="700" letter-spacing="15">NO STEP</text>
      <path d="M26 34v101M486 34v101" stroke="#b4382c" stroke-width="6"/>
    </svg>
  `);

  const sharkMouth = svgDataUrl(`
    <svg xmlns="http://www.w3.org/2000/svg" width="560" height="330" viewBox="0 0 560 330">
      <path d="M21 152C77 67 247 30 444 73c43 9 77 23 95 37-50-5-99 3-140 23-75 36-172 50-279 35-34-4-63-10-99-16Z" fill="#d9cfb8" stroke="#171813" stroke-width="14" stroke-linejoin="round"/>
      <path d="M48 169c83 13 181 7 272-20 56-17 115-24 181-18-50 89-170 155-303 141-70-8-124-47-150-103Z" fill="#8c2d24" stroke="#171813" stroke-width="14" stroke-linejoin="round"/>
      <path d="M63 172c84 18 195 7 287-28 46-18 97-20 146-13-36 27-69 57-107 78-83 47-197 49-280 4-20-11-35-25-46-41Z" fill="#651c18"/>
      <g fill="#eee6d3" stroke="#191a15" stroke-width="3" stroke-linejoin="round">
        <path d="M89 170l27-31 20 38zM155 163l29-37 17 40zM225 150l31-40 15 42zM295 133l30-38 13 38zM363 115l25-35 12 33zM429 97l19-30 12 28z"/>
      </g>
      <g fill="#e7dcc6" stroke="#191a15" stroke-width="3" stroke-linejoin="round">
        <path d="M92 216l28 31 17-35zM161 241l27 33 17-38zM233 255l24 31 16-34zM302 257l20 27 15-28zM369 247l16 24 14-24z"/>
      </g>
      <path d="M42 165c26 74 93 132 185 148M472 87c-84 17-201 26-322 8" fill="none" stroke="#e8dfcc" stroke-width="4" opacity=".2"/>
      <path d="M430 226c-24 16-52 26-84 29M111 83c22-13 45-22 69-28" fill="none" stroke="#171813" stroke-width="7" opacity=".6"/>
      <g fill="#b4382c">
        <path d="M499 36l8-25 8 25 24 8-24 8-8 25-8-25-24-8z"/>
      </g>
    </svg>
  `);

  const eye = svgDataUrl(`
    <svg xmlns="http://www.w3.org/2000/svg" width="512" height="256" viewBox="0 0 512 256">
      <path d="M18 128C90 49 186 19 284 32c84 11 149 49 210 96-63 47-128 84-212 96-98 13-192-17-264-96Z" fill="#e4dcc9" stroke="#181913" stroke-width="10"/>
      <ellipse cx="260" cy="128" rx="82" ry="78" fill="#9d3326" stroke="#181913" stroke-width="8"/>
      <ellipse cx="260" cy="128" rx="35" ry="71" fill="#151711"/>
      <circle cx="278" cy="99" r="13" fill="#e9e3d5"/>
      <path d="M69 126c56-45 120-65 186-64" fill="none" stroke="#b4382c" stroke-width="11" stroke-linecap="round"/>
    </svg>
  `);

  return [
    {
      id: 'builtin-soviet-star',
      name: '红星徽记',
      nameEn: 'SOVIET STAR',
      category: '阵营徽记',
      src: soviStar,
      width: 512,
      height: 512,
      builtin: true,
      size: 0,
    },
    {
      id: 'builtin-us-star',
      name: '美军白星',
      nameEn: 'US STAR & BAR',
      category: '阵营徽记',
      src: usStar,
      width: 512,
      height: 300,
      builtin: true,
      size: 0,
    },
    {
      id: 'builtin-raf',
      name: '皇家空军圆徽',
      nameEn: 'RAF ROUNDEL',
      category: '阵营徽记',
      src: rafRoundel,
      width: 512,
      height: 512,
      builtin: true,
      size: 0,
    },
    {
      id: 'builtin-kill-marks',
      name: '击坠标记',
      nameEn: 'KILL MARKS',
      category: '战果标记',
      src: killMarks,
      width: 512,
      height: 260,
      builtin: true,
      size: 0,
    },
    {
      id: 'builtin-hazard',
      name: '警示斜纹',
      nameEn: 'HAZARD STRIPES',
      category: '工业标识',
      src: hazardStripes,
      width: 512,
      height: 172,
      builtin: true,
      size: 0,
    },
    {
      id: 'builtin-serial-204',
      name: '战术编号 204',
      nameEn: 'SERIAL 204',
      category: '文字编号',
      src: serial,
      width: 512,
      height: 210,
      builtin: true,
      size: 0,
    },
    {
      id: 'builtin-no-step',
      name: '禁止踩踏',
      nameEn: 'NO STEP',
      category: '机务标识',
      src: noStep,
      width: 512,
      height: 170,
      builtin: true,
      size: 0,
    },
    {
      id: 'builtin-shark-mouth',
      name: '鲨鱼嘴',
      nameEn: 'SHARK MOUTH',
      category: '机头涂鸦',
      src: sharkMouth,
      width: 560,
      height: 330,
      builtin: true,
      size: 0,
    },
    {
      id: 'builtin-eye',
      name: '猛禽之眼',
      nameEn: 'FALCON EYE',
      category: '机头涂鸦',
      src: eye,
      width: 512,
      height: 256,
      builtin: true,
      size: 0,
    },
  ];
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('当前浏览器不支持 IndexedDB'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE)) {
        database.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('本地素材库不可用'));
    request.onblocked = () => reject(new Error('本地素材库被其他窗口占用'));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('素材写入失败'));
    transaction.onabort = () => reject(transaction.error || new Error('素材写入被中止'));
  });
}

async function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`无法读取文件：${file.name}`));
    reader.readAsDataURL(file);
  });
}

function createThumbnail(src) {
  return src;
}

export class AssetLibrary {
  /**
   * @param {(assets:any[])=>void} onChange
   */
  constructor(onChange = () => {}) {
    this.builtins = builtInAssets();
    this.userAssets = [];
    this.selectedId = null;
    this.onChange = onChange;
    this.imageCache = new Map();
    this.usingIndexedDb = true;
    this.database = null;
    this.desktopStore = window.desktop?.assets || null;
  }

  get persistent() {
    return Boolean(this.desktopStore || this.database);
  }

  get assets() {
    return [...this.userAssets, ...this.builtins];
  }

  get selected() {
    return this.assets.find((asset) => asset.id === this.selectedId) || null;
  }

  async init() {
    if (this.desktopStore) {
      try {
        const result = await this.desktopStore.load();
        if (!result?.ok) throw new Error(result?.error || '本地贴花库读取失败');
        this.userAssets = (result.assets || []).filter((asset) => asset?.src);
        this.emit();
        return this;
      } catch (error) {
        console.warn('[HANGAR] Desktop decal store unavailable, falling back:', error);
        this.desktopStore = null;
      }
    }
    try {
      this.database = await openDatabase();
      this.userAssets = await this.loadUserAssets();
    } catch (error) {
      this.usingIndexedDb = false;
      console.warn('[HANGAR] IndexedDB unavailable:', error);
    }
    this.emit();
    return this;
  }

  async loadUserAssets() {
    if (!this.database) return [];
    try {
      return await new Promise((resolve, reject) => {
        const tx = this.database.transaction(STORE, 'readonly');
        const request = tx.objectStore(STORE).getAll();
        request.onsuccess = () => {
          const rows = (request.result || []).filter((row) => row?.src);
          rows.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
          resolve(rows.map((row) => ({ ...row, builtin: false })));
        };
        request.onerror = () => reject(request.error);
      });
    } catch (error) {
      console.warn('[HANGAR] Could not read saved assets:', error);
      return [];
    }
  }

  emit() {
    this.onChange(this.assets);
  }

  select(id) {
    this.selectedId = id;
    this.emit();
    return this.selected;
  }

  async addFiles(files) {
    const results = [];
    const errors = [];
    for (const file of files) {
      try {
        if (!file || !(file.type?.startsWith('image/') || /\.(png|jpe?g|webp|avif|gif|bmp|svg)$/i.test(file.name))) {
          errors.push(`${file?.name || '文件'} 不是受支持的图片`);
          continue;
        }
        if (file.size > 24 * 1024 * 1024) {
          errors.push(`${file.name} 超过 24 MB`);
          continue;
        }
        const sourceData = await readFileAsDataUrl(file);
        const image = await loadImage(sourceData);
        let src = sourceData;
        let width = image.naturalWidth || image.width;
        let height = image.naturalHeight || image.height;
        const maxSide = 4096;
        if (width > maxSide || height > maxSide) {
          const ratio = Math.min(maxSide / width, maxSide / height);
          const targetWidth = Math.max(1, Math.round(width * ratio));
          const targetHeight = Math.max(1, Math.round(height * ratio));
          const canvas = document.createElement('canvas');
          canvas.width = targetWidth;
          canvas.height = targetHeight;
          const ctx = canvas.getContext('2d');
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(image, 0, 0, targetWidth, targetHeight);
          src = canvas.toDataURL('image/png');
          width = targetWidth;
          height = targetHeight;
        }
        const asset = {
          id: `user-${crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`}`,
          name: stripExtension(baseName(file.name)).slice(0, 48) || '未命名素材',
          nameEn: 'USER IMAGE',
          category: '我的素材',
          src,
          thumb: createThumbnail(src),
          width,
          height,
          builtin: false,
          size: file.size,
          createdAt: Date.now(),
        };
        this.imageCache.set(asset.id, image);
        this.userAssets.push(asset);
        try {
          await this.persistAsset(asset);
        } catch (error) {
          console.warn('[HANGAR] Asset could not be persisted:', error);
          this.usingIndexedDb = false;
        }
        results.push(asset);
      } catch (error) {
        errors.push(`${file?.name || '图片'}：${error.message || '无法载入'}`);
      }
    }
    this.emit();
    return { assets: results, errors };
  }

  async remove(id) {
    const asset = this.userAssets.find((entry) => entry.id === id);
    if (!asset) return false;
    this.userAssets = this.userAssets.filter((entry) => entry.id !== id);
    this.imageCache.delete(id);
    if (this.selectedId === id) this.selectedId = null;
    try {
      await this.deletePersistedAsset(id);
    } catch (error) {
      console.warn('[HANGAR] Could not delete persisted asset:', error);
    }
    this.emit();
    return true;
  }

  async persistAsset(asset) {
    if (this.desktopStore) {
      const result = await this.desktopStore.save({
        id: asset.id,
        name: asset.name,
        category: asset.category,
        src: asset.src,
        width: asset.width,
        height: asset.height,
        size: asset.size,
        createdAt: asset.createdAt,
      });
      if (!result?.ok) throw new Error(result?.error || '贴花写入失败');
      return;
    }
    if (!this.database) throw new Error('本地贴花库不可用');
    const tx = this.database.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put({
      id: asset.id,
      name: asset.name,
      category: asset.category,
      src: asset.src,
      width: asset.width,
      height: asset.height,
      size: asset.size,
      createdAt: asset.createdAt,
    });
    await transactionDone(tx);
  }

  async deletePersistedAsset(id) {
    if (this.desktopStore) {
      const result = await this.desktopStore.remove(id);
      if (!result?.ok) throw new Error(result?.error || '贴花删除失败');
      return;
    }
    if (!this.database) return;
    const tx = this.database.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    await transactionDone(tx);
  }

  async getImage(assetOrId) {
    const asset =
      typeof assetOrId === 'string' ? this.assets.find((entry) => entry.id === assetOrId) : assetOrId;
    if (!asset) return null;
    if (this.imageCache.has(asset.id)) return this.imageCache.get(asset.id);
    const image = await loadImage(asset.src);
    this.imageCache.set(asset.id, image);
    return image;
  }

  assetById(id) {
    return this.assets.find((asset) => asset.id === id) || null;
  }
}

export function assetCardHtml(asset, selected, canDelete) {
  return `
    <button class="asset-card${selected ? ' is-selected' : ''}" data-asset-id="${escapeHtml(asset.id)}" title="点击使用「${escapeHtml(asset.name)}」">
      <span class="asset-thumb"><img src="${asset.src}" alt="${escapeHtml(asset.name)}" loading="lazy" draggable="false" /></span>
      <span class="asset-info"><b>${escapeHtml(asset.name)}</b><small>${escapeHtml(asset.category || asset.nameEn || 'DECAL')}${
        asset.builtin ? '' : ` · ${asset.width}×${asset.height}`
      }</small></span>
      ${
        canDelete
          ? `<span class="asset-delete" data-delete-asset="${escapeHtml(asset.id)}" title="删除素材" role="button">×</span>`
          : ''
      }
    </button>`;
}

export function assetSummary(asset) {
  if (!asset) return '未选择图片';
  return `${asset.width} × ${asset.height}${asset.size ? ` · ${formatBytes(asset.size)}` : ' · 内置素材'}`;
}
