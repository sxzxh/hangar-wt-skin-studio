import { unwrapGeometry } from './unwrap-core.js';

let worker = null;
let workerFailed = false;
let requestCounter = 0;
const pending = new Map();

function shouldForceAutoPack() {
  try {
    return new URLSearchParams(window.location.search).has('forceAutoUv');
  } catch {
    return false;
  }
}

function stageForCategory(category) {
  const text = String(category || '').toLowerCase();
  if (text.includes('pack')) return { stage: 'pack', base: 58, span: 34 };
  if (text.includes('output')) return { stage: 'output', base: 92, span: 8 };
  if (text.includes('add')) return { stage: 'prepare', base: 0, span: 10 };
  return { stage: 'charts', base: 10, span: 48 };
}

function getWorker() {
  if (worker || workerFailed) return worker;
  if (!window.Worker) {
    workerFailed = true;
    return null;
  }
  try {
    worker = new Worker(new URL('./unwrap.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (event) => {
      const message = event.data || {};
      const entry = pending.get(message.id);
      if (!entry) return;
      if (message.type === 'progress') {
        const stage = stageForCategory(message.category);
        const percent = stage.base + (Math.min(100, Math.max(0, message.value)) / 100) * stage.span;
        entry.onProgress?.({
          percent,
          stage: stage.stage,
          detail: `${message.category || 'UV'} ${Math.round(message.value)}%`,
          attempt: message.attempt,
        });
        return;
      }
      pending.delete(message.id);
      clearTimeout(entry.timeout);
      if (message.type === 'result') {
        entry.resolve(message.result);
      } else {
        const error = new Error(message.message || 'UV 展开失败');
        error.stack = message.stack || error.stack;
        error.fromWorker = true;
        entry.reject(error);
      }
    };
    worker.onerror = (event) => {
      console.error('[HANGAR] UV worker error:', event);
      workerFailed = true;
      worker?.terminate?.();
      worker = null;
      for (const [id, entry] of pending) {
        pending.delete(id);
        clearTimeout(entry.timeout);
        const error = new Error(event.message || 'UV 工作线程崩溃');
        error.workerCrash = true;
        entry.reject(error);
      }
    };
  } catch (error) {
    console.warn('[HANGAR] Worker creation failed:', error);
    workerFailed = true;
    worker = null;
  }
  return worker;
}

let fallbackModulePromise = null;
async function getFallbackModule() {
  if (!fallbackModulePromise) {
    fallbackModulePromise = (async () => {
      const [{ default: createXAtlas }, { default: wasmUrl }] = await Promise.all([
        import('xatlas-wasm'),
        import('../vendor/xatlas.wasm?url'),
      ]);
      return createXAtlas({
        locateFile: (path) => (path.endsWith('.wasm') ? wasmUrl : path),
      });
    })();
  }
  return fallbackModulePromise;
}

/**
 * Unwrap geometry in a dedicated module worker; if the worker cannot start,
 * fall back to the WASM module on the main thread.
 */
export async function unwrapGeometryAsync({ positions, indices, textureSize = 2048, onProgress = () => {} }) {
  const activeWorker = getWorker();
  if (!activeWorker) {
    onProgress({ percent: 2, stage: 'fallback', detail: '使用主线程 UV 引擎…' });
    const module = await getFallbackModule();
    return unwrapGeometry(module, {
      positions,
      indices,
      textureSize,
      forceAutoPack: shouldForceAutoPack(),
      onProgress: (attempt, category, value) => {
        const stage = stageForCategory(category);
        onProgress({
          percent: stage.base + (value / 100) * stage.span,
          stage: stage.stage,
          detail: `${category} ${Math.round(value)}%`,
          attempt,
        });
      },
    });
  }

  const id = ++requestCounter;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error('UV 展开超时，请尝试简化模型后重试'));
    }, 240000);
    pending.set(id, { resolve, reject, onProgress, timeout });
    try {
      activeWorker.postMessage({
        id,
        positions,
        indices,
        textureSize,
        forceAutoPack: shouldForceAutoPack(),
      });
    } catch (error) {
      pending.delete(id);
      clearTimeout(timeout);
      reject(error);
    }
  });
}

export function disposeUnwrapWorker() {
  worker?.terminate?.();
  worker = null;
  pending.forEach((entry) => clearTimeout(entry.timeout));
  pending.clear();
}
