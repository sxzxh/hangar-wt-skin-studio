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
let assetEditorWindow = null;
let assetEditorPayload = null;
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
    title: 'HANGAR — 战雷涂装工坊 v1.5.14',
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

const EXTRACTOR_FILE_NAME = 'DagorAssetExplorer.exe';
const EXTRACTOR_URL =
  process.env.HANGAR_EXTRACTOR_URL ||
  'https://github.com/quentin-dh/Dagor-Asset-Explorer/releases/download/v1.0.0/DagorAssetExplorer.exe';
const EXTRACTOR_EXPECTED_SIZE =
  Number(process.env.HANGAR_EXTRACTOR_SIZE) || 39235877;
const CDK_SETTINGS_NAME = 'asset-extractor-settings.json';
const CDK_BUNDLE_EXTENSIONS = new Set([
  '.obj',
  '.mtl',
  '.glb',
  '.gltf',
  '.bin',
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
const MODEL_FILE_RE = /\.(obj|glb|gltf)$/i;

function cdkSettingsPath() {
  return path.join(app.getPath('userData'), CDK_SETTINGS_NAME);
}

async function loadCdkSettings() {
  try {
    const raw = await fsp.readFile(cdkSettingsPath(), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      executable: typeof parsed.executable === 'string' ? parsed.executable : '',
      gameDir: typeof parsed.gameDir === 'string' ? parsed.gameDir : '',
      outputDir: typeof parsed.outputDir === 'string' ? parsed.outputDir : '',
      commandTemplate:
        typeof parsed.commandTemplate === 'string' ? parsed.commandTemplate : '',
    };
  } catch {
    return { executable: '', gameDir: '', outputDir: '', commandTemplate: '' };
  }
}

async function saveCdkSettings(next) {
  const current = await loadCdkSettings();
  const merged = {
    executable:
      typeof next?.executable === 'string' ? next.executable : current.executable,
    gameDir: typeof next?.gameDir === 'string' ? next.gameDir : current.gameDir,
    outputDir:
      typeof next?.outputDir === 'string' ? next.outputDir : current.outputDir,
    commandTemplate:
      typeof next?.commandTemplate === 'string'
        ? next.commandTemplate
        : current.commandTemplate,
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
    } else if (entry.isFile() && MODEL_FILE_RE.test(entry.name)) {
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
      if (MODEL_FILE_RE.test(ext) && !isSelected) continue;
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

function decodeToolOutput(chunk) {
  const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    try {
      return new TextDecoder('gbk').decode(buffer);
    } catch {
      return buffer.toString('utf8');
    }
  }
}

function interpolateExtractorCommand(template, values) {
  return String(template || '').replace(
    /\{(exe|game|vehicle|output)\}/g,
    (_match, key) => values[key] || '',
  );
}

async function runExtractorCommand(settings, vehicle) {
  const executable = String(settings.executable || '');
  const gameDir = String(settings.gameDir || '');
  const outputDir = String(settings.outputDir || '');
  const template = String(settings.commandTemplate || '').trim();
  if (!executable) throw new Error('请先选择资产提取工具');
  if (!gameDir) throw new Error('请先选择战雷游戏目录');
  if (!outputDir) throw new Error('请先选择模型输出目录');
  if (!vehicle) throw new Error('请先导入官方范本以确定载具');
  await fsp.mkdir(outputDir, { recursive: true });
  const isScript = /\.(bat|cmd)$/i.test(executable);
  if (!template && !isScript) throw new Error('请填写提取工具命令模板');
  const command = isScript
    ? `"${executable}"`
    : interpolateExtractorCommand(template, {
        exe: executable,
        game: gameDir,
        vehicle,
        output: outputDir,
      });
  const env = isScript
    ? {
        ...process.env,
        HANGAR_EXE: executable,
        HANGAR_GAME: gameDir,
        HANGAR_VEHICLE: vehicle,
        HANGAR_OUTPUT: outputDir,
      }
    : process.env;
  const log = [];
  const result = await new Promise((resolve) => {
    let settled = false;
    let child;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    try {
      child = spawn(command, {
        cwd: path.dirname(executable),
        env,
        shell: true,
        windowsHide: true,
      });
    } catch (error) {
      resolve({ code: -1, log: error.message || String(error) });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finish({ code: -2, log: [...log, '提取超时（10 分钟）'].join('\n') });
    }, 10 * 60 * 1000);
    child.stdout?.on('data', (chunk) => {
      log.push(decodeToolOutput(chunk));
      if (log.join('').length > 8000) log.shift();
    });
    child.stderr?.on('data', (chunk) => {
      log.push(decodeToolOutput(chunk));
      if (log.join('').length > 8000) log.shift();
    });
    child.on('error', (error) => {
      finish({ code: -1, log: error.message || String(error) });
    });
    child.on('close', (code) => finish({ code, log: log.join('') }));
  });
  if (result.code !== 0) {
    const logText = String(result.log || '').trim().slice(-1600);
    throw new Error(
      `提取工具退出码 ${result.code}${logText ? `：${logText}` : ''}`,
    );
  }
  await new Promise((resolve) => setTimeout(resolve, 900));
  const modelPath = await findLatestModel(outputDir);
  if (!modelPath) throw new Error('提取完成，但输出目录中没有 OBJ / GLB / GLTF');
  const files = await collectCdkBundle(path.dirname(modelPath), modelPath);
  if (!files.length) throw new Error('输出目录中没有可导入的模型文件');
  return {
    modelPath,
    root: path.dirname(modelPath),
    files,
    log: String(result.log || '').trim().slice(-1600),
  };
}

function extractorDir() {
  return path.join(app.getPath('userData'), 'tools');
}

function extractorPath() {
  return path.join(extractorDir(), EXTRACTOR_FILE_NAME);
}

async function extractorStatus() {
  const target = extractorPath();
  const stat = await fsp.stat(target).catch(() => null);
  return {
    installed: Boolean(stat?.isFile() && stat.size > 1024 * 1024),
    path: target,
    size: stat?.size || 0,
    expectedSize: EXTRACTOR_EXPECTED_SIZE,
  };
}

function resolveGameRoot(input) {
  if (!input) return null;
  const selected = path.resolve(String(input));
  const candidates = [
    { root: selected, res: path.join(selected, 'content', 'base', 'res') },
    { root: path.dirname(selected), res: path.join(selected, 'base', 'res') },
    {
      root: path.dirname(path.dirname(selected)),
      res: path.join(selected, 'res'),
    },
    {
      root: path.dirname(path.dirname(path.dirname(selected))),
      res: selected,
    },
    { root: path.dirname(selected), res: path.join(selected, 'content', 'base', 'res') },
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate.res, 'riDesc.bin'))) {
      return candidate;
    }
  }
  return null;
}

function headlessExtractorPath() {
  const packaged = path.join(process.resourcesPath, 'extractor', 'DagorHeadless.exe');
  if (fs.existsSync(packaged)) return packaged;
  return path.join(__dirname, 'extractor', 'DagorHeadless.exe');
}

async function runHeadlessExtractor({ gameDir, vehicle, outputDir, lod = 0 }) {
  const resolved = resolveGameRoot(gameDir);
  if (!resolved) {
    throw new Error(
      `在“${gameDir}”下找不到 content/base/res/riDesc.bin；请选择 War Thunder 游戏根目录，或包含 content/base/res 的目录`,
    );
  }
  const executable = headlessExtractorPath();
  const stat = await fsp.stat(executable).catch(() => null);
  if (!stat?.isFile()) throw new Error('内置 Dagor 提取器缺失');
  const vehicleDir = path.join(
    outputDir,
    vehicle.replace(/[\\/:*?"<>|\s]+/g, '_'),
  );
  await fsp.mkdir(vehicleDir, { recursive: true });
  const log = [];
  const result = await new Promise((resolve) => {
    let settled = false;
    const child = spawn(
      executable,
      ['--game', resolved.root, '--vehicle', vehicle, '--out', vehicleDir, '--lod', String(Math.max(0, Number(lod) || 0))],
      { cwd: path.dirname(executable), windowsHide: true },
    );
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      if (!settled) {
        settled = true;
        resolve({ code: -2, log: [...log, '提取超时（5 分钟）'].join('\n') });
      }
    }, 5 * 60 * 1000);
    const onData = (chunk) => {
      const text = decodeToolOutput(chunk);
      log.push(text);
      if (log.join('').length > 12000) log.shift();
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: -1, log: error.message || String(error) });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, log: log.join('') });
    });
  });
  const lines = String(result.log || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .reverse();
  let payload = null;
  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed.ok === 'boolean') {
        payload = parsed;
        break;
      }
    } catch {
      /* ignore log line */
    }
  }
  if (result.code !== 0) {
    throw new Error(
      payload?.error ||
        `Dagor 提取器退出码 ${result.code}：${lines[0] || '未知错误'}`,
    );
  }
  if (!payload?.ok) {
    throw new Error(payload?.error || 'Dagor 提取器没有返回有效结果');
  }
  const modelPath = payload.obj || (await findLatestModel(vehicleDir));
  if (!modelPath) throw new Error('Dagor 提取器没有输出 OBJ');
  const files = await collectCdkBundle(path.dirname(modelPath), modelPath);
  return {
    modelPath,
    root: path.dirname(modelPath),
    outputDir: vehicleDir,
    files,
    payload,
    log: String(result.log || '').trim().slice(-1800),
  };
}

let extractorDownloadPromise = null;

async function ensureExtractor() {
  const status = await extractorStatus();
  if (status.installed) return { ok: true, installed: true, ...status };
  if (extractorDownloadPromise) return extractorDownloadPromise;
  extractorDownloadPromise = downloadExtractor().finally(() => {
    extractorDownloadPromise = null;
  });
  return extractorDownloadPromise;
}

async function downloadExtractor() {
  await fsp.mkdir(extractorDir(), { recursive: true });
  const target = extractorPath();
  const temp = `${target}.part`;
  await fsp.rm(temp, { force: true });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10 * 60 * 1000);
  let writeStream = null;
  try {
    const response = await fetch(EXTRACTOR_URL, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'HANGAR-WT-Skin-Studio' },
    });
    if (!response.ok || !response.body) {
      throw new Error(`下载失败：HTTP ${response.status}`);
    }
    const total =
      Number(response.headers.get('content-length')) || EXTRACTOR_EXPECTED_SIZE;
    writeStream = fs.createWriteStream(temp);
    let received = 0;
    let lastSent = 0;
    for await (const chunk of response.body) {
      const buffer = Buffer.from(chunk);
      received += buffer.length;
      await new Promise((resolve, reject) => {
        writeStream.write(buffer, (error) => (error ? reject(error) : resolve()));
      });
      const now = Date.now();
      if (now - lastSent > 250 || received >= total) {
        lastSent = now;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('hangar:extractor-progress', {
            received,
            total,
          });
        }
      }
    }
    await new Promise((resolve) => writeStream.end(resolve));
    writeStream = null;
    const stat = await fsp.stat(temp);
    if (stat.size !== EXTRACTOR_EXPECTED_SIZE) {
      throw new Error(
        `文件大小不正确（${stat.size}，应为 ${EXTRACTOR_EXPECTED_SIZE}），请重试`,
      );
    }
    await fsp.rename(temp, target);
    return { ok: true, ...(await extractorStatus()) };
  } catch (error) {
    try {
      writeStream?.destroy();
    } catch {
      /* ignore */
    }
    await fsp.rm(temp, { force: true }).catch(() => {});
    return { ok: false, error: error.message || String(error) };
  } finally {
    clearTimeout(timeout);
  }
}

async function findLatestModel(root) {
  const files = await scanObjTree(root);
  const ranked = [];
  for (const file of files) {
    const stat = await fsp.stat(file).catch(() => null);
    if (stat?.isFile()) ranked.push({ file, mtime: stat.mtimeMs });
  }
  ranked.sort((a, b) => b.mtime - a.mtime);
  return ranked[0]?.file || '';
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
  await fsp.mkdir(outputDir, { recursive: true });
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
  ipcMain.handle('hangar:open-blender', async (_event, payload = {}) => {
    const blenderDir = process.env.HANGAR_BLENDER_DIR || 'H:\\blander';
    const blenderExe = path.join(blenderDir, 'blender.exe');
    if (!fs.existsSync(blenderExe)) {
      throw new Error(`找不到 Blender：${blenderExe}`);
    }
    const addonSource = app.isPackaged
      ? path.join(process.resourcesPath, 'blender-addon', 'hangar_parts.py')
      : path.join(__dirname, '..', 'tools', 'blender', 'hangar_parts.py');
    if (!fs.existsSync(addonSource)) {
      throw new Error(`找不到 Blender 插件：${addonSource}`);
    }
    const versionDir = fs
      .readdirSync(blenderDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d+\.\d+$/.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .pop();
    if (!versionDir) throw new Error('找不到 Blender 版本目录');
    const scriptsDir = path.join(blenderDir, versionDir, 'scripts');
    const addonDir = path.join(scriptsDir, 'addons');
    const startupDir = path.join(scriptsDir, 'startup');
    fs.mkdirSync(addonDir, { recursive: true });
    fs.mkdirSync(startupDir, { recursive: true });
    const addonTarget = path.join(addonDir, 'hangar_parts.py');
    fs.copyFileSync(addonSource, addonTarget);
    fs.writeFileSync(
      path.join(startupDir, 'hangar_parts_auto.py'),
      [
        'import importlib',
        'import os',
        'import sys',
        '',
        'ADDON_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "addons"))',
        'if ADDON_DIR not in sys.path:',
        '    sys.path.insert(0, ADDON_DIR)',
        '',
        'def register():',
        '    importlib.import_module("hangar_parts").register()',
        '',
        'def unregister():',
        '    importlib.import_module("hangar_parts").unregister()',
        '',
      ].join('\n'),
      'utf8',
    );
    const scenePath = String(payload.scenePath || '');
    const args = scenePath && fs.existsSync(scenePath) ? [scenePath] : [];
    const child = spawn(blenderExe, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
    return { ok: true, blender: blenderExe, addon: addonTarget };
  });

  ipcMain.handle('hangar:blender-scene-import', async () => {
    const blenderDir = process.env.HANGAR_BLENDER_DIR || 'H:\\blander';
    const blenderExe = path.join(blenderDir, 'blender.exe');
    if (!fs.existsSync(blenderExe)) throw new Error(`找不到 Blender：${blenderExe}`);
    const script = app.isPackaged
      ? path.join(process.resourcesPath, 'blender-addon', 'hangar_scene.py')
      : path.join(__dirname, '..', 'tools', 'blender', 'hangar_scene.py');
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: '选择模型交给 Blender 导入',
      properties: ['openFile'],
      filters: [
        { name: '模型', extensions: ['obj', 'glb', 'gltf', 'stl', 'fbx'] },
      ],
    });
    if (picked.canceled || !picked.filePaths[0]) return { canceled: true };
    const source = picked.filePaths[0];
    const sessionDir = path.join(app.getPath('userData'), 'blender-sessions');
    await fsp.mkdir(sessionDir, { recursive: true });
    const sessionId = `hangar-${Date.now()}`;
    const target = path.join(sessionDir, `${sessionId}.glb`);
    const blendTarget = path.join(sessionDir, `${sessionId}.blend`);
    const stdout = await new Promise((resolve, reject) => {
      const child = spawn(
        blenderExe,
        ['-b', '--factory-startup', '--python', script, '--', source, target, blendTarget],
        { windowsHide: true },
      );
      let output = '';
      let errorOutput = '';
      child.stdout.on('data', (chunk) => { output += chunk.toString(); });
      child.stderr.on('data', (chunk) => { errorOutput += chunk.toString(); });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve(output);
        else reject(new Error(errorOutput.slice(-2000) || `Blender 退出码 ${code}`));
      });
    });
    if (!fs.existsSync(target)) throw new Error('Blender 没有输出 GLB');
    const marker = stdout.match(/HANGAR_SCENE_JSON=(.+)/);
    const summary = marker ? JSON.parse(marker[1]) : { objects: [] };
    const bytes = await fsp.readFile(target);
    await fsp.unlink(target).catch(() => {});
    return {
      canceled: false,
      name: path.basename(source),
      objects: summary.objects,
      data: bytes,
      scenePath: blendTarget,
    };
  });

  ipcMain.handle('hangar:blender-scene-hide', async (_event, payload = {}) => {
    const blenderDir = process.env.HANGAR_BLENDER_DIR || 'H:\\blander';
    const blenderExe = path.join(blenderDir, 'blender.exe');
    const scenePath = String(payload.scenePath || '');
    if (!scenePath || !fs.existsSync(scenePath)) {
      return { ok: false, reason: 'missing-scene' };
    }
    const script = app.isPackaged
      ? path.join(process.resourcesPath, 'blender-addon', 'hangar_scene_hide.py')
      : path.join(__dirname, '..', 'tools', 'blender', 'hangar_scene_hide.py');
    const payloadPath = path.join(app.getPath('temp'), `hangar-hide-${Date.now()}.json`);
    await fsp.writeFile(
      payloadPath,
      JSON.stringify({ hidden: payload.hidden || [] }),
      'utf8',
    );
    await new Promise((resolve, reject) => {
      const child = spawn(
        blenderExe,
        ['-b', scenePath, '--python', script, '--', payloadPath],
        { windowsHide: true },
      );
      let errorOutput = '';
      child.stderr.on('data', (chunk) => { errorOutput += chunk.toString(); });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(errorOutput.slice(-1500) || `Blender 退出码 ${code}`));
      });
    });
    await fsp.unlink(payloadPath).catch(() => {});
    return { ok: true };
  });

  ipcMain.handle('hangar:blender-scene-sync', async (_event, payload = {}) => {
    const blenderDir = process.env.HANGAR_BLENDER_DIR || 'H:\\blander';
    const blenderExe = path.join(blenderDir, 'blender.exe');
    const scenePath = String(payload.scenePath || '');
    if (!scenePath || !fs.existsSync(scenePath)) {
      return { ok: false, reason: 'missing-scene' };
    }
    const script = app.isPackaged
      ? path.join(process.resourcesPath, 'blender-addon', 'hangar_scene_ops.py')
      : path.join(__dirname, '..', 'tools', 'blender', 'hangar_scene_ops.py');
    const payloadPath = path.join(app.getPath('temp'), `hangar-ops-${Date.now()}.json`);
    await fsp.writeFile(
      payloadPath,
      JSON.stringify({
        hidden: payload.hidden || [],
        selected: payload.selected || [],
        transform: payload.transform || {},
      }),
      'utf8',
    );
    await new Promise((resolve, reject) => {
      const child = spawn(
        blenderExe,
        ['-b', scenePath, '--python', script, '--', payloadPath],
        { windowsHide: true },
      );
      let errorOutput = '';
      child.stderr.on('data', (chunk) => { errorOutput += chunk.toString(); });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(errorOutput.slice(-1500) || `Blender 退出码 ${code}`));
      });
    });
    await fsp.unlink(payloadPath).catch(() => {});
    return { ok: true };
  });

  ipcMain.handle('hangar:blender-scene-texture', async (_event, payload = {}) => {
    const blenderDir = process.env.HANGAR_BLENDER_DIR || 'H:\\blander';
    const blenderExe = path.join(blenderDir, 'blender.exe');
    const scenePath = String(payload.scenePath || '');
    if (!scenePath || !fs.existsSync(scenePath)) {
      return { ok: false, reason: 'missing-scene' };
    }
    if (!payload.imageBase64) throw new Error('没有贴图数据');
    const imagePath = path.join(app.getPath('temp'), `hangar-texture-${Date.now()}.png`);
    await fsp.writeFile(imagePath, Buffer.from(payload.imageBase64, 'base64'));
    const script = app.isPackaged
      ? path.join(process.resourcesPath, 'blender-addon', 'hangar_scene_texture.py')
      : path.join(__dirname, '..', 'tools', 'blender', 'hangar_scene_texture.py');
    await new Promise((resolve, reject) => {
      const child = spawn(
        blenderExe,
        ['-b', scenePath, '--python', script, '--', imagePath],
        { windowsHide: true },
      );
      let errorOutput = '';
      child.stderr.on('data', (chunk) => { errorOutput += chunk.toString(); });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(errorOutput.slice(-1500) || `Blender 退出码 ${code}`));
      });
    });
    await fsp.unlink(imagePath).catch(() => {});
    return { ok: true };
  });

  ipcMain.handle('hangar:blender-scene-export', async (_event, payload = {}) => {
    const blenderDir = process.env.HANGAR_BLENDER_DIR || 'H:\\blander';
    const blenderExe = path.join(blenderDir, 'blender.exe');
    const scenePath = String(payload.scenePath || '');
    if (!scenePath || !fs.existsSync(scenePath)) {
      return { ok: false, reason: 'missing-scene' };
    }
    const picked = await dialog.showSaveDialog(mainWindow, {
      title: 'Blender 导出模型',
      defaultPath: path.join(app.getPath('documents'), 'hangar-scene.glb'),
      filters: [
        { name: 'GLB', extensions: ['glb'] },
        { name: 'glTF', extensions: ['gltf'] },
        { name: 'OBJ', extensions: ['obj'] },
        { name: 'FBX', extensions: ['fbx'] },
      ],
    });
    if (picked.canceled || !picked.filePath) return { canceled: true };
    const script = app.isPackaged
      ? path.join(process.resourcesPath, 'blender-addon', 'hangar_scene_export.py')
      : path.join(__dirname, '..', 'tools', 'blender', 'hangar_scene_export.py');
    await new Promise((resolve, reject) => {
      const child = spawn(
        blenderExe,
        ['-b', scenePath, '--python', script, '--', picked.filePath],
        { windowsHide: true },
      );
      let errorOutput = '';
      child.stderr.on('data', (chunk) => { errorOutput += chunk.toString(); });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(errorOutput.slice(-1500) || `Blender 退出码 ${code}`));
      });
    });
    return { ok: true, path: picked.filePath };
  });

  ipcMain.handle('hangar:blender-scene-pull', async (_event, payload = {}) => {
    const blenderDir = process.env.HANGAR_BLENDER_DIR || 'H:\\blander';
    const blenderExe = path.join(blenderDir, 'blender.exe');
    const scenePath = String(payload.scenePath || '');
    if (!scenePath || !fs.existsSync(scenePath)) {
      return { ok: false, reason: 'missing-scene' };
    }
    const script = app.isPackaged
      ? path.join(process.resourcesPath, 'blender-addon', 'hangar_scene_pull.py')
      : path.join(__dirname, '..', 'tools', 'blender', 'hangar_scene_pull.py');
    const stdout = await new Promise((resolve, reject) => {
      const child = spawn(
        blenderExe,
        ['-b', scenePath, '--python', script],
        { windowsHide: true },
      );
      let output = '';
      let errorOutput = '';
      child.stdout.on('data', (chunk) => { output += chunk.toString(); });
      child.stderr.on('data', (chunk) => { errorOutput += chunk.toString(); });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve(output);
        else reject(new Error(errorOutput.slice(-1500) || `Blender 退出码 ${code}`));
      });
    });
    const marker = stdout.match(/HANGAR_PULL_JSON=(.+)/);
    if (!marker) throw new Error('Blender 没有返回场景状态');
    return { ok: true, ...JSON.parse(marker[1]) };
  });

  ipcMain.handle('hangar:blender-scene-mesh', async (_event, payload = {}) => {
    const blenderDir = process.env.HANGAR_BLENDER_DIR || 'H:\\blander';
    const blenderExe = path.join(blenderDir, 'blender.exe');
    const scenePath = String(payload.scenePath || '');
    if (!scenePath || !fs.existsSync(scenePath)) {
      return { ok: false, reason: 'missing-scene' };
    }
    const target = path.join(app.getPath('temp'), `hangar-pull-${Date.now()}.glb`);
    const script = app.isPackaged
      ? path.join(process.resourcesPath, 'blender-addon', 'hangar_scene_export.py')
      : path.join(__dirname, '..', 'tools', 'blender', 'hangar_scene_export.py');
    await new Promise((resolve, reject) => {
      const child = spawn(
        blenderExe,
        ['-b', scenePath, '--python', script, '--', target],
        { windowsHide: true },
      );
      let errorOutput = '';
      child.stderr.on('data', (chunk) => { errorOutput += chunk.toString(); });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(errorOutput.slice(-1500) || `Blender 退出码 ${code}`));
      });
    });
    const bytes = await fsp.readFile(target);
    await fsp.unlink(target).catch(() => {});
    return { ok: true, data: bytes };
  });

  ipcMain.handle('hangar:blender-model-op', async (_event, payload = {}) => {
    const blenderDir = process.env.HANGAR_BLENDER_DIR || 'H:\\blander';
    const blenderExe = path.join(blenderDir, 'blender.exe');
    const scenePath = String(payload.scenePath || '');
    if (!scenePath || !fs.existsSync(scenePath)) {
      return { ok: false, reason: 'missing-scene' };
    }
    const script = app.isPackaged
      ? path.join(process.resourcesPath, 'blender-addon', 'hangar_scene_model.py')
      : path.join(__dirname, '..', 'tools', 'blender', 'hangar_scene_model.py');
    const payloadPath = path.join(app.getPath('temp'), `hangar-model-${Date.now()}.json`);
    await fsp.writeFile(
      payloadPath,
      JSON.stringify({
        op: payload.op,
        selectedOnly: Boolean(payload.selectedOnly),
        levels: payload.levels || 1,
        distance: payload.distance || 0.0001,
        width: payload.width || 0.01,
        segments: payload.segments || 1,
        thickness: payload.thickness || 0.01,
        ratio: payload.ratio || 0.5,
      }),
      'utf8',
    );
    await new Promise((resolve, reject) => {
      const child = spawn(
        blenderExe,
        ['-b', scenePath, '--python', script, '--', payloadPath],
        { windowsHide: true },
      );
      let errorOutput = '';
      child.stderr.on('data', (chunk) => { errorOutput += chunk.toString(); });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(errorOutput.slice(-1500) || `Blender 退出码 ${code}`));
      });
    });
    await fsp.unlink(payloadPath).catch(() => {});
    return { ok: true };
  });

  ipcMain.handle('hangar:blender-isolate-uv', async (_event, payload = {}) => {
    const blenderDir = process.env.HANGAR_BLENDER_DIR || 'H:\\blander';
    const blenderExe = path.join(blenderDir, 'blender.exe');
    const scenePath = String(payload.scenePath || '');
    if (!scenePath || !fs.existsSync(scenePath)) {
      return { ok: false, reason: 'missing-scene' };
    }
    const script = app.isPackaged
      ? path.join(process.resourcesPath, 'blender-addon', 'hangar_uv_isolate.py')
      : path.join(__dirname, '..', 'tools', 'blender', 'hangar_uv_isolate.py');
    const outputPath = path.join(
      app.getPath('temp'),
      `hangar-uv-isolated-${Date.now()}.glb`,
    );
    await new Promise((resolve, reject) => {
      const child = spawn(
        blenderExe,
        ['-b', scenePath, '--python', script, '--', scenePath, outputPath],
        { windowsHide: true },
      );
      let errorOutput = '';
      child.stderr.on('data', (chunk) => { errorOutput += chunk.toString(); });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(errorOutput.slice(-1500) || `Blender 退出码 ${code}`));
      });
    });
    const bytes = await fsp.readFile(outputPath);
    const name = path.basename(outputPath);
    await fsp.unlink(outputPath).catch(() => {});
    return { ok: true, name, data: bytes };
  });

  ipcMain.handle('hangar:open-asset-editor', async (_event, payload = {}) => {
    assetEditorPayload = payload || {};
    if (assetEditorWindow && !assetEditorWindow.isDestroyed()) {
      assetEditorWindow.focus();
      return { ok: true };
    }
    assetEditorWindow = new BrowserWindow({
      width: 1280,
      height: 840,
      minWidth: 960,
      minHeight: 640,
      parent: mainWindow || undefined,
      backgroundColor: '#0c0e0e',
      title: 'HANGAR 素材编辑器',
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'editor-preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    assetEditorWindow.once('ready-to-show', () => assetEditorWindow?.show());
    assetEditorWindow.on('closed', () => {
      assetEditorWindow = null;
    });
    try {
      await assetEditorWindow.loadFile(path.join(__dirname, 'editor.html'));
    } catch (error) {
      assetEditorWindow?.destroy();
      assetEditorWindow = null;
      throw error;
    }
    return { ok: true };
  });

  ipcMain.handle('asset-editor:get-init', () => assetEditorPayload);

  ipcMain.handle('asset-editor:save', async (_event, payload = {}) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('asset-editor:result', payload);
    }
    if (assetEditorWindow && !assetEditorWindow.isDestroyed()) assetEditorWindow.close();
    assetEditorWindow = null;
    return { ok: true };
  });

  ipcMain.handle('asset-editor:cancel', () => {
    if (assetEditorWindow && !assetEditorWindow.isDestroyed()) assetEditorWindow.close();
    assetEditorWindow = null;
    return { ok: true };
  });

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
      title: '选择资产提取工具',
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
      title: '选择资产提取输出目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
    const settings = await saveCdkSettings({ outputDir: result.filePaths[0] });
    return { ok: true, settings };
  });

  ipcMain.handle('hangar:extractor-choose-game', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择 War Thunder 游戏目录',
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
    const resolved = resolveGameRoot(result.filePaths[0]);
    if (!resolved) {
      return {
        ok: false,
        error:
          '所选目录下找不到 content/base/res/riDesc.bin；请选择 War Thunder 游戏根目录',
      };
    }
    const settings = await saveCdkSettings({ gameDir: resolved.root });
    return { ok: true, settings, resolvedGameRoot: resolved.root };
  });

  ipcMain.handle('hangar:extractor-save-settings', async (_event, settings = {}) => {
    try {
      return { ok: true, settings: await saveCdkSettings(settings) };
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
  });

  ipcMain.handle('hangar:extractor-run', async (_event, vehicle = '') => {
    try {
      const settings = await loadCdkSettings();
      const result = await runExtractorCommand(settings, String(vehicle || '').trim());
      return { ok: true, ...result };
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
  });

  ipcMain.handle('hangar:cdk-launch', async (_event, executable = '') => {
    try {
      const target = String(executable || (await loadCdkSettings()).executable || '');
      const stat = await fsp.stat(target).catch(() => null);
      if (!stat?.isFile()) throw new Error('请先选择资产提取工具');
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
      if (!stat?.isFile() || !MODEL_FILE_RE.test(target)) {
        throw new Error('没有找到可导入的 OBJ / GLB / GLTF');
      }
      const files = await collectCdkBundle(path.dirname(target), target);
      if (!files.length) throw new Error('模型目录中没有可导入文件');
      return { ok: true, root: path.dirname(target), files };
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
  });

  ipcMain.handle('hangar:extractor-status', async () => {
    return { ok: true, ...(await extractorStatus()) };
  });

  ipcMain.handle('hangar:extractor-ensure', async () => {
    return ensureExtractor();
  });

  ipcMain.handle('hangar:extractor-download', async () => {
    return downloadExtractor();
  });

  ipcMain.handle('hangar:extractor-run-headless', async (_event, payload = {}) => {
    try {
      const gameDir = String(payload.gameDir || '');
      const vehicle = String(payload.vehicle || '').trim();
      const outputDir = String(payload.outputDir || '');
      if (!gameDir) throw new Error('请先选择战雷游戏目录');
      if (!vehicle) throw new Error('请先导入官方范本以确定载具');
      if (!outputDir) throw new Error('请先选择模型输出目录');
      const result = await runHeadlessExtractor({
        gameDir,
        vehicle,
        outputDir,
        lod: Number(payload.lod) || 0,
      });
      return { ok: true, ...result };
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
  });

  ipcMain.handle('hangar:extractor-launch', async () => {
    try {
      const status = await extractorStatus();
      if (!status.installed) throw new Error('内置提取器尚未安装');
      const child = spawn(status.path, [], {
        cwd: path.dirname(status.path),
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.unref();
      return { ok: true, pid: child.pid, path: status.path };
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
