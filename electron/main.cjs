'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const DIST_ROOT = path.join(__dirname, '..', 'dist');
const DEFAULT_STATIC_PORT = 47831;
const ASSET_STORE_NAME = 'decal-library';
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
};

let mainWindow = null;
let server = null;
let serverPort = 0;

function startStaticServer() {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(path.join(DIST_ROOT, 'index.html'))) {
      reject(new Error('找不到 dist/index.html，请先运行 npm run build。'));
      return;
    }
    server = http.createServer((req, res) => {
      try {
        const requestUrl = new URL(req.url || '/', 'http://127.0.0.1');
        let pathname = decodeURIComponent(requestUrl.pathname);
        if (pathname === '/') pathname = '/index.html';
        const normalized = path.normalize(pathname).replace(/^([/\\])+/, '');
        const filePath = path.join(DIST_ROOT, normalized);
        const rootWithSep = DIST_ROOT.endsWith(path.sep) ? DIST_ROOT : DIST_ROOT + path.sep;
        if (filePath !== DIST_ROOT && !filePath.startsWith(rootWithSep)) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Forbidden');
          return;
        }
        fs.stat(filePath, (error, stats) => {
          if (error || !stats.isFile()) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not found');
            return;
          }
          const extension = path.extname(filePath).toLowerCase();
          const immutableAsset =
            extension !== '.html' &&
            /\.[a-z0-9_-]{8,}\.(?:js|css|woff2?|wasm|png|jpg|webp)$/i.test(path.basename(filePath));
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[extension] || 'application/octet-stream',
            'Content-Length': stats.size,
            'Cache-Control': immutableAsset
              ? 'public, max-age=31536000, immutable'
              : extension === '.html'
                ? 'no-cache'
                : 'public, max-age=3600',
          });
          const stream = fs.createReadStream(filePath);
          stream.on('error', () => {
            if (!res.headersSent) res.writeHead(500);
            res.end();
          });
          stream.pipe(res);
        });
      } catch (error) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal server error');
      }
    });
    server.on('error', reject);
    // A stable origin is required for localStorage/IndexedDB continuity. A
    // random port used to make every launch look like a different site, so
    // imported decals and user settings appeared to vanish after restart.
    const port = Number(process.env.HANGAR_STATIC_PORT) || DEFAULT_STATIC_PORT;
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      serverPort = typeof address === 'object' && address ? address.port : port;
      resolve(serverPort);
    });
  });
}

function stopStaticServer() {
  if (!server) return;
  try {
    server.close();
  } catch {
    /* ignore */
  }
  server = null;
}

function buildFilterName(filters) {
  return Array.isArray(filters) && filters.length ? filters : [{ name: 'All Files', extensions: ['*'] }];
}

function ensureExtension(filePath, filters) {
  if (path.extname(filePath)) return filePath;
  if (!Array.isArray(filters) || !filters.length) return filePath;
  const extension = filters[0]?.extensions?.[0];
  if (!extension || extension === '*') return filePath;
  return `${filePath}.${extension.replace(/^\./, '')}`;
}

function assetStoreDir() {
  return path.join(app.getPath('userData'), ASSET_STORE_NAME);
}

function assetIndexPath() {
  return path.join(assetStoreDir(), 'index.json');
}

function sanitizeAssetId(value) {
  return String(value || '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 120);
}

const ASSET_EXTENSIONS = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
};

async function readAssetIndex() {
  try {
    const text = await fs.promises.readFile(assetIndexPath(), 'utf8');
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeAssetIndex(rows) {
  await fs.promises.mkdir(assetStoreDir(), { recursive: true });
  const target = assetIndexPath();
  const temp = `${target}.${process.pid}.tmp`;
  await fs.promises.writeFile(temp, JSON.stringify(rows, null, 2), 'utf8');
  try {
    await fs.promises.rename(temp, target);
  } catch {
    await fs.promises.copyFile(temp, target);
    await fs.promises.unlink(temp).catch(() => {});
  }
}

function parseDataUrl(source) {
  const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/i.exec(String(source || ''));
  if (!match) throw new Error('贴花图片数据格式无效');
  const mime = (match[1] || 'image/png').toLowerCase();
  if (!ASSET_EXTENSIONS[mime]) throw new Error(`不支持的贴花图片格式：${mime}`);
  const buffer = match[2]
    ? Buffer.from(match[3], 'base64')
    : Buffer.from(decodeURIComponent(match[3]), 'utf8');
  if (!buffer.length) throw new Error('贴花图片为空');
  return { mime, extension: ASSET_EXTENSIONS[mime], buffer };
}

async function loadStoredAssets() {
  const rows = await readAssetIndex();
  const result = [];
  for (const row of rows) {
    const id = sanitizeAssetId(row?.id);
    const filename = path.basename(String(row?.file || ''));
    if (!id || !filename || !/^[a-zA-Z0-9._-]+$/.test(filename)) continue;
    try {
      const buffer = await fs.promises.readFile(path.join(assetStoreDir(), filename));
      result.push({
        id,
        name: String(row.name || '未命名素材').slice(0, 80),
        nameEn: 'USER IMAGE',
        category: String(row.category || '我的素材').slice(0, 40),
        src: `data:${row.mime || 'image/png'};base64,${buffer.toString('base64')}`,
        width: Number(row.width) || 1,
        height: Number(row.height) || 1,
        builtin: false,
        size: Number(row.size) || buffer.length,
        createdAt: Number(row.createdAt) || Date.now(),
      });
    } catch (error) {
      console.warn('[HANGAR] Saved decal could not be read:', filename, error.message);
    }
  }
  return result.sort((a, b) => a.createdAt - b.createdAt);
}

async function saveStoredAsset(payload = {}) {
  const id = sanitizeAssetId(payload.id);
  if (!id) throw new Error('贴花缺少有效 ID');
  if (String(payload.src || '').length > 40 * 1024 * 1024) {
    throw new Error('贴花图片超过 30 MB');
  }
  const { mime, extension, buffer } = parseDataUrl(payload.src);
  await fs.promises.mkdir(assetStoreDir(), { recursive: true });
  const rows = await readAssetIndex();
  const previous = rows.find((row) => sanitizeAssetId(row?.id) === id);
  const filename = `${id}.${extension}`;
  await fs.promises.writeFile(path.join(assetStoreDir(), filename), buffer);
  if (previous?.file && previous.file !== filename) {
    await fs.promises.unlink(path.join(assetStoreDir(), path.basename(previous.file))).catch(() => {});
  }
  const row = {
    id,
    name: String(payload.name || '未命名素材').slice(0, 80),
    category: String(payload.category || '我的素材').slice(0, 40),
    mime,
    file: filename,
    width: Number(payload.width) || 1,
    height: Number(payload.height) || 1,
    size: Number(payload.size) || buffer.length,
    createdAt: Number(payload.createdAt) || Date.now(),
  };
  const next = rows.filter((entry) => sanitizeAssetId(entry?.id) !== id);
  next.push(row);
  await writeAssetIndex(next);
  return { ok: true, asset: row };
}

async function deleteStoredAsset(rawId) {
  const id = sanitizeAssetId(rawId);
  const rows = await readAssetIndex();
  const row = rows.find((entry) => sanitizeAssetId(entry?.id) === id);
  if (row?.file) {
    await fs.promises
      .unlink(path.join(assetStoreDir(), path.basename(String(row.file))))
      .catch(() => {});
  }
  await writeAssetIndex(rows.filter((entry) => sanitizeAssetId(entry?.id) !== id));
  return { ok: true };
}

async function createWindow() {
  const preload = path.join(__dirname, 'preload.cjs');
  const iconPath = path.join(__dirname, '..', 'build', 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1640,
    height: 1000,
    minWidth: 1120,
    minHeight: 700,
    show: false,
    backgroundColor: '#0c0e0e',
    title: 'HANGAR — 战雷涂装工坊 v1.3.0',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.once('ready-to-show', () => {
    try {
      mainWindow.maximize();
    } catch {
      /* ignore */
    }
    mainWindow.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const expected = `http://127.0.0.1:${serverPort}/`;
    if (!url.startsWith(expected)) {
      event.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });

  // Chromium silently blocks the window close when a page has a beforeunload
  // handler. Show a real native confirmation instead, and explicitly allow
  // unload when the user chooses to leave.
  mainWindow.webContents.on('will-prevent-unload', (event) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: ['退出并丢弃修改', '取消'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: '未保存的修改',
      message: '当前涂装包含尚未保存的修改。',
      detail: '直接退出会丢失这些修改。建议先到“文件”选项卡保存工程。',
    });
    if (choice === 0) event.preventDefault();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  const url = process.env.HANGAR_DEV_SERVER_URL || `http://127.0.0.1:${serverPort}/`;
  await mainWindow.loadURL(url);
}

const CDK_SETTINGS_NAME = 'cdk-settings.json';
const CDK_BUNDLE_EXTENSIONS = new Set([
  '.obj',
  '.mtl',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.tga',
  '.bmp',
  '.svg',
]);
let cdkWatchTimer = null;
let cdkNotifyTimer = null;
let cdkKnownObjs = new Set();

function cdkSettingsPath() {
  return path.join(app.getPath('userData'), CDK_SETTINGS_NAME);
}

async function loadCdkSettings() {
  try {
    const raw = await fsp.readFile(cdkSettingsPath(), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      executable: typeof parsed.executable === 'string' ? parsed.executable : '',
      outputDir: typeof parsed.outputDir === 'string' ? parsed.outputDir : '',
    };
  } catch {
    return { executable: '', outputDir: '' };
  }
}

async function saveCdkSettings(next) {
  const current = await loadCdkSettings();
  const merged = {
    executable:
      typeof next?.executable === 'string' ? next.executable : current.executable,
    outputDir:
      typeof next?.outputDir === 'string' ? next.outputDir : current.outputDir,
  };
  await fsp.mkdir(path.dirname(cdkSettingsPath()), { recursive: true });
  await fsp.writeFile(cdkSettingsPath(), JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

async function scanObjTree(root, depth = 0, out = []) {
  if (depth > 5 || out.length >= 300) return out;
  let entries = [];
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (out.length >= 300) break;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      await scanObjTree(full, depth + 1, out);
    } else if (entry.isFile() && /\.obj$/i.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

async function collectCdkBundle(root, selectedObj) {
  const files = [];
  const walk = async (dir, depth) => {
    if (depth > 5 || files.length >= 300) return;
    let entries = [];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= 300) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      const isSelected = path.resolve(full) === path.resolve(selectedObj);
      if (ext === '.obj' && !isSelected) continue;
      if (!isSelected && !CDK_BUNDLE_EXTENSIONS.has(ext)) continue;
      const stat = await fsp.stat(full).catch(() => null);
      if (!stat || stat.size > 256 * 1024 * 1024) continue;
      files.push({
        name: entry.name,
        relativePath: path.relative(root, full),
        data: new Uint8Array(await fsp.readFile(full)),
      });
    }
  };
  await walk(root, 0);
  return files;
}

function stopCdkWatch() {
  if (cdkWatchTimer) clearInterval(cdkWatchTimer);
  if (cdkNotifyTimer) clearTimeout(cdkNotifyTimer);
  cdkWatchTimer = null;
  cdkNotifyTimer = null;
  cdkKnownObjs = new Set();
}

async function startCdkWatch(outputDir) {
  stopCdkWatch();
  const stat = await fsp.stat(outputDir).catch(() => null);
  if (!stat?.isDirectory()) throw new Error('CDK 导出目录不存在');
  const initial = await scanObjTree(outputDir);
  cdkKnownObjs = new Set(initial.map((file) => path.resolve(file)));
  cdkWatchTimer = setInterval(async () => {
    const current = await scanObjTree(outputDir);
    const fresh = current.filter((file) => !cdkKnownObjs.has(path.resolve(file)));
    for (const file of fresh) cdkKnownObjs.add(path.resolve(file));
    if (!fresh.length || !mainWindow || mainWindow.isDestroyed()) return;
    if (cdkNotifyTimer) clearTimeout(cdkNotifyTimer);
    cdkNotifyTimer = setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('hangar:cdk-obj', fresh[fresh.length - 1]);
      }
    }, 1200);
  }, 2000);
  return { watching: true, known: initial.length };
}

function registerIpc() {
  ipcMain.handle('hangar:quit-app', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      app.quit();
      return { ok: true };
    }
    mainWindow.close();
    return { ok: true };
  });

  ipcMain.handle('hangar:save-file', async (_event, payload = {}) => {
    try {
      const win = BrowserWindow.getFocusedWindow() || mainWindow;
      const filters = buildFilterName(payload.filters);
      const suggested = ensureExtension(
        payload.defaultPath || 'warpaint_skin.png',
        filters,
      );
      const result = await dialog.showSaveDialog(win, {
        title: '保存导出文件',
        defaultPath: suggested,
        filters,
        properties: ['createDirectory', 'showOverwriteConfirmation'],
      });
      if (result.canceled || !result.filePath) {
        return { canceled: true, saved: false };
      }
      const target = ensureExtension(result.filePath, filters);
      let data = payload.data;
      if (typeof data === 'string') {
        await fs.promises.writeFile(target, data, 'utf8');
      } else {
        if (data instanceof ArrayBuffer) data = new Uint8Array(data);
        if (data?.buffer) data = Buffer.from(data.buffer, data.byteOffset || 0, data.byteLength);
        if (!Buffer.isBuffer(data)) data = Buffer.from(data || []);
        await fs.promises.writeFile(target, data);
      }
      return { canceled: false, saved: true, path: target };
    } catch (error) {
      console.error('[HANGAR] Save failed:', error);
      return { canceled: false, saved: false, error: error.message || String(error) };
    }
  });

  ipcMain.handle('hangar:assets-load', async () => {
    try {
      return { ok: true, assets: await loadStoredAssets() };
    } catch (error) {
      console.error('[HANGAR] Decal library load failed:', error);
      return { ok: false, assets: [], error: error.message || String(error) };
    }
  });

  ipcMain.handle('hangar:assets-save', async (_event, payload = {}) => {
    try {
      return await saveStoredAsset(payload);
    } catch (error) {
      console.error('[HANGAR] Decal library save failed:', error);
      return { ok: false, error: error.message || String(error) };
    }
  });

  ipcMain.handle('hangar:assets-delete', async (_event, id) => {
    try {
      return await deleteStoredAsset(id);
    } catch (error) {
      console.error('[HANGAR] Decal library delete failed:', error);
      return { ok: false, error: error.message || String(error) };
    }
  });

  ipcMain.handle('hangar:cdk-settings-get', async () => {
    return { ok: true, settings: await loadCdkSettings() };
  });

  ipcMain.handle('hangar:cdk-settings-save', async (_event, settings = {}) => {
    try {
      return { ok: true, settings: await saveCdkSettings(settings) };
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
  });

  ipcMain.handle('hangar:cdk-choose-exe', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择 War Thunder CDK / Asset Viewer',
      properties: ['openFile'],
      filters: [
        { name: 'Windows 程序', extensions: ['exe', 'bat', 'cmd'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
    const settings = await saveCdkSettings({ executable: result.filePaths[0] });
    return { ok: true, settings };
  });

  ipcMain.handle('hangar:cdk-choose-output', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择 CDK 的 OBJ 导出目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
    const settings = await saveCdkSettings({ outputDir: result.filePaths[0] });
    return { ok: true, settings };
  });

  ipcMain.handle('hangar:cdk-launch', async (_event, executable = '') => {
    try {
      const target = String(executable || (await loadCdkSettings()).executable || '');
      const stat = await fsp.stat(target).catch(() => null);
      if (!stat?.isFile()) throw new Error('请先设置 CDK / Asset Viewer 程序路径');
      const child = spawn(target, [], {
        cwd: path.dirname(target),
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.unref();
      return { ok: true, pid: child.pid };
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
  });

  ipcMain.handle('hangar:cdk-watch-start', async (_event, outputDir = '') => {
    try {
      const target = String(outputDir || (await loadCdkSettings()).outputDir || '');
      if (!target) throw new Error('请先选择 CDK 导出目录');
      await saveCdkSettings({ outputDir: target });
      const result = await startCdkWatch(target);
      return { ok: true, ...result };
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
  });

  ipcMain.handle('hangar:cdk-watch-stop', () => {
    stopCdkWatch();
    return { ok: true };
  });

  ipcMain.handle('hangar:cdk-read-bundle', async (_event, objPath = '') => {
    try {
      const target = path.resolve(String(objPath));
      const stat = await fsp.stat(target).catch(() => null);
      if (!stat?.isFile() || !/\.obj$/i.test(target)) {
        throw new Error('没有找到 CDK 导出的 OBJ');
      }
      const files = await collectCdkBundle(path.dirname(target), target);
      if (!files.length) throw new Error('OBJ 目录中没有可导入文件');
      return { ok: true, root: path.dirname(target), files };
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
  });

  ipcMain.handle('hangar:app-info', () => ({
    version: app.getVersion(),
    name: app.getName(),
    platform: process.platform,
    electron: process.versions.electron,
  }));
}

const singleInstanceLock = app.requestSingleInstanceLock();
if (!singleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    app.setAppUserModelId('studio.hangar.wtskin');
    Menu.setApplicationMenu(null);
    registerIpc();
    try {
      await startStaticServer();
      await createWindow();
    } catch (error) {
      dialog.showErrorBox(
        'HANGAR 启动失败',
        `${error.message || String(error)}\n\n请确认已经执行 npm run build 并生成了 dist 目录。`,
      );
      app.quit();
    }
  });

  app.on('activate', async () => {
    if (!mainWindow) {
      try {
        await createWindow();
      } catch (error) {
        console.error(error);
      }
    }
  });

  app.on('window-all-closed', () => {
    stopCdkWatch();
    stopStaticServer();
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    stopCdkWatch();
    stopStaticServer();
  });
}
