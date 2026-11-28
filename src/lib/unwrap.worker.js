import createXAtlas from 'xatlas-wasm';
import wasmUrl from '../vendor/xatlas.wasm?url';
import { unwrapGeometry } from './unwrap-core.js';

let modulePromise = null;
let lastProgressAt = 0;

async function getModule() {
  if (!modulePromise) {
    modulePromise = createXAtlas({
      locateFile: (path) => (path.endsWith('.wasm') ? wasmUrl : path),
    });
  }
  return modulePromise;
}

self.onmessage = async (event) => {
  const { id, positions, indices, textureSize, forceAutoPack } = event.data || {};
  if (!id) return;
  try {
    const xatlas = await getModule();
    const onProgress = (attempt, category, value) => {
      const now = performance.now();
      if (value < 100 && now - lastProgressAt < 45) return;
      lastProgressAt = now;
      self.postMessage({
        type: 'progress',
        id,
        attempt,
        category,
        value,
      });
    };
    const result = unwrapGeometry(xatlas, {
      positions,
      indices,
      textureSize,
      forceAutoPack,
      onProgress,
    });
    self.postMessage(
      { type: 'result', id, result },
      [result.uv.buffer, result.xrefs.buffer, result.indices.buffer],
    );
  } catch (error) {
    self.postMessage({
      type: 'error',
      id,
      message: error?.message || String(error),
      stack: error?.stack || '',
    });
  }
};
