import JSZip from 'jszip';
import { fileExtension } from './ui.js';

const SKIP_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

export function isZipFile(file) {
  return fileExtension(file?.name) === 'zip';
}

export function isProjectFile(file) {
  return fileExtension(file?.name) === 'hangar';
}

function mimeFor(name) {
  const ext = fileExtension(name);
  return (
    {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
      svg: 'image/svg+xml',
      tga: 'image/x-tga',
      bin: 'application/octet-stream',
      glb: 'model/gltf-binary',
      gltf: 'model/gltf+json',
      obj: 'text/plain',
      mtl: 'text/plain',
      stl: 'model/stl',
    }[ext] || 'application/octet-stream'
  );
}

/**
 * Turn a model ZIP into File objects the existing importer can consume.
 * Relative paths are retained on each File so MTL `textures/...` references
 * resolve even when two textures share a basename.
 */
export async function expandModelArchive(file, { onProgress } = {}) {
  const zip = await JSZip.loadAsync(file, {
    onProgress: (meta) =>
      onProgress?.({ percent: meta.percent, stage: '读取 ZIP', detail: file.name }),
  });
  const files = [];
  const entries = Object.values(zip.files);
  let done = 0;
  for (const entry of entries) {
    if (entry.dir) continue;
    const normalized = entry.name.replace(/\\/g, '/');
    if (normalized.startsWith('__MACOSX/')) continue;
    const parts = normalized.split('/');
    const basename = parts[parts.length - 1];
    if (SKIP_NAMES.has(basename.toLowerCase())) continue;
    const blob = await entry.async('blob');
    const extracted = new File([blob], basename, {
      type: mimeFor(basename),
      lastModified: Date.now(),
    });
    extracted.relativePath = normalized;
    files.push(extracted);
    done += 1;
    if (done % 4 === 0) {
      onProgress?.({
        percent: Math.round((done / Math.max(1, entries.length)) * 100),
        stage: '解压模型包',
        detail: `${done}/${entries.length} 个文件`,
      });
    }
  }
  if (!files.some((entry) => ['stl', 'obj', 'gltf', 'glb'].includes(fileExtension(entry.name)))) {
    throw new Error('ZIP 中没有找到 STL / OBJ / GLTF / GLB 模型文件');
  }
  return files;
}

export async function expandModelArchives(files, { onProgress } = {}) {
  const expanded = [];
  const zips = files.filter(isZipFile);
  const others = files.filter((file) => !isZipFile(file));
  if (!zips.length) return files;
  for (let i = 0; i < zips.length; i += 1) {
    const zipFiles = await expandModelArchive(zips[i], {
      onProgress: (event) =>
        onProgress?.({
          ...event,
          percent: Math.round(((i + (event.percent || 0) / 100) / Math.max(1, zips.length)) * 100),
        }),
    });
    expanded.push(...zipFiles);
  }
  return [...others, ...expanded];
}
