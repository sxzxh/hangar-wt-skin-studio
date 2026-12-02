import * as THREE from 'three';
import JSZip from 'jszip';

const PROJECT_FORMAT = 'HANGAR_PROJECT';
const PROJECT_VERSION = 1;
const COMPRESSION_SUPPORTED =
  typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';

function report(callback, percent, stage, detail) {
  try {
    callback?.({ percent, stage, detail });
  } catch {
    /* progress callbacks must never break a save */
  }
}

function typedBytes(array) {
  return new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
}

async function gzipBytes(bytes) {
  if (!COMPRESSION_SUPPORTED) return { bytes, compressed: false };
  const compressed = await new Response(
    new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip')),
  ).arrayBuffer();
  return { bytes: new Uint8Array(compressed), compressed: true };
}

async function gunzipBytes(bytes, compressed) {
  if (!compressed) return bytes;
  if (!COMPRESSION_SUPPORTED) throw new Error('当前环境不支持解压 .hangar 工程');
  const raw = await new Response(
    new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')),
  ).arrayBuffer();
  return new Uint8Array(raw);
}

function packMask(mask) {
  if (!mask?.length) return new Uint8Array(0);
  const packed = new Uint8Array(Math.ceil(mask.length / 8));
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i]) packed[i >> 3] |= 1 << (i & 7);
  }
  return packed;
}

function unpackMask(bytes, pixelCount) {
  const mask = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    mask[i] = (bytes[i >> 3] >> (i & 7)) & 1;
  }
  return mask;
}

function canvasBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('无法生成图层 PNG'))), 'image/png');
  });
}

function decodeImage(blob) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(blob);
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('工程中的图层图片损坏'));
    };
    image.src = url;
  });
}

function decodeDecalImage(blob) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(blob);
    image.onload = () => resolve({ image, url });
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('工程中的贴花图片损坏'));
    };
    image.src = url;
  });
}

function imagePngBlob(image) {
  const width = Math.max(1, image.naturalWidth || image.width || 1);
  const height = Math.max(1, image.naturalHeight || image.height || 1);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0, width, height);
  return canvasBlob(canvas);
}

async function blobToCanvas(blob, size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  try {
    const bitmap = await createImageBitmap(blob);
    ctx.drawImage(bitmap, 0, 0, size, size);
    bitmap.close?.();
  } catch {
    const image = await decodeImage(blob);
    ctx.drawImage(image, 0, 0, size, size);
  }
  return canvas;
}

function cleanBaseName(name) {
  return (
    String(name || 'hangar-project')
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, '_')
      .replace(/^[_ .-]+|[_ .-]+$/g, '')
      .slice(0, 90) || 'hangar-project'
  );
}

/**
 * Build a self-contained `.hangar` project archive. Geometry is gzip-compressed
 * when the runtime supports CompressionStream; layer PNGs are stored as-is.
 */
export async function buildProjectFile({
  model,
  layers,
  activeId,
  projectName,
  settings = {},
  camera = null,
  decals = [],
  onProgress,
}) {
  if (!model?.geometry) throw new Error('没有可保存的模型');
  if (!layers?.length) throw new Error('没有可保存的图层');
  const textureSize = model.textureSize || layers[0]?.canvas?.width || 4096;
  const zip = new JSZip();
  const manifest = {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    app: 'HANGAR · 战雷涂装工坊',
    appVersion: '1.3.0',
    createdAt: new Date().toISOString(),
    projectName: projectName || model.name || '涂装工程',
    textureSize,
    activeLayerIndex: Math.max(
      0,
      layers.findIndex((layer) => layer.id === activeId),
    ),
    layers: layers.map((layer) => ({
      name: layer.name,
      opacity: layer.opacity,
      blend: layer.blend,
      visible: layer.visible,
      locked: layer.locked,
      decal: layer.decal
        ? {
            mode: layer.decal.mode || 'surface',
            assetId: layer.decal.assetId,
            anchor: layer.decal.anchor,
            normal: layer.decal.normal,
            right: layer.decal.right,
            up: layer.decal.up,
            width: layer.decal.width,
            height: layer.decal.height,
            rotation: layer.decal.rotation,
            flipX: layer.decal.flipX,
            flipY: layer.decal.flipY,
          }
        : null,
    })),
    model: {
      name: model.name,
      format: model.format,
      fileSize: model.fileSize,
      stats: model.stats,
      sourceTransform: model.sourceTransform,
      parts: model.parts || [],
    },
    settings,
    camera,
    decals: [],
    geometry: {},
    mask: null,
  };

  report(onProgress, 3, '准备工程', '读取模型几何体…');
  const position = model.geometry.getAttribute('position');
  const normal = model.geometry.getAttribute('normal');
  const uv = model.geometry.getAttribute('uv');
  const index = model.geometry.getIndex();
  if (!position || !uv) throw new Error('模型缺少可保存的位置或 UV 数据');
  const vertexCount = position.count;
  const indexArray =
    index?.array?.length
      ? index.array instanceof Uint32Array
        ? index.array
        : new Uint32Array(index.array)
      : new Uint32Array(vertexCount).map((_, i) => i);
  const normalArray = normal?.array?.length
    ? normal.array
    : new Float32Array(vertexCount * 3);

  const attributes = [
    ['position', typedBytes(position.array), position.itemSize, 'Float32'],
    ['normal', typedBytes(normalArray), 3, 'Float32'],
    ['uv', typedBytes(uv.array), uv.itemSize, 'Float32'],
    ['index', typedBytes(indexArray), 1, 'Uint32'],
  ];

  for (let i = 0; i < attributes.length; i += 1) {
    const [name, bytes, itemSize, type] = attributes[i];
    report(onProgress, 8 + i * 9, '压缩几何体', `${name.toUpperCase()} · ${(bytes.byteLength / 1048576).toFixed(1)} MB`);
    const packed = await gzipBytes(bytes);
    const file = `geometry/${name}.bin${packed.compressed ? '.gz' : ''}`;
    zip.file(file, packed.bytes);
    manifest.geometry[name] = {
      file,
      count: name === 'index' ? indexArray.length : position.count,
      itemSize,
      type,
      compressed: packed.compressed,
    };
  }

  if (model.faceParts?.length) {
    report(onProgress, 44, '保存部件', '写入部件索引…');
    const packed = await gzipBytes(typedBytes(model.faceParts));
    const file = `geometry/face-parts.bin${packed.compressed ? '.gz' : ''}`;
    zip.file(file, packed.bytes);
    manifest.faceParts = {
      file,
      count: model.faceParts.length,
      type: 'Uint32',
      compressed: packed.compressed,
    };
  }

  if (model.partGeometries?.length) {
    zip.file('part-geometries.json', JSON.stringify(model.partGeometries));
    manifest.partGeometries = { file: 'part-geometries.json' };
  }

  if (model.chartMask?.length) {
    report(onProgress, 45, '压缩 UV 掩码', '保存油漆桶边界…');
    const packedMask = packMask(model.chartMask);
    const packed = await gzipBytes(packedMask);
    const file = `mask.bin${packed.compressed ? '.gz' : ''}`;
    zip.file(file, packed.bytes);
    manifest.mask = {
      file,
      width: textureSize,
      height: textureSize,
      pixelCount: model.chartMask.length,
      compressed: packed.compressed,
    };
  }

  for (let i = 0; i < layers.length; i += 1) {
    report(
      onProgress,
      48 + (i / layers.length) * 28,
      '写入图层',
      `${i + 1}/${layers.length} · ${layers[i].name}`,
    );
    const blob = await canvasBlob(layers[i].canvas);
    zip.file(`layers/${String(i).padStart(3, '0')}.png`, blob);
  }

  for (let i = 0; i < decals.length; i += 1) {
    const decal = decals[i];
    if (!decal?.image) continue;
    report(
      onProgress,
      76 + (i / Math.max(1, decals.length)) * 4,
      '保存贴花',
      `${i + 1}/${decals.length} · ${decal.name || '贴花'}`,
    );
    const snapshot = decal.snapshot();
    delete snapshot.imageSrc;
    const file = `decals/${String(i).padStart(3, '0')}.png`;
    zip.file(file, await imagePngBlob(decal.image));
    manifest.decals.push({
      ...snapshot,
      file,
      imageWidth: decal.imageWidth,
      imageHeight: decal.imageHeight,
    });
  }

  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  report(onProgress, 79, '打包工程', '生成 .hangar 文件…');
  const blob = await zip.generateAsync(
    {
      type: 'blob',
      compression: 'STORE',
      streamFiles: false,
    },
    (meta) => report(onProgress, 80 + meta.percent * 0.18, '打包工程', `${Math.round(meta.percent)}%`),
  );
  report(onProgress, 99, '完成', '工程已打包');
  return {
    blob,
    filename: `${cleanBaseName(projectName || model.name)}.hangar`,
    manifest,
    size: blob.size,
  };
}

export async function readProjectFile(file, { onProgress } = {}) {
  report(onProgress, 2, '读取工程', file.name);
  const zip = await JSZip.loadAsync(file, {
    onProgress: (meta) => report(onProgress, 3 + meta.percent * 0.15, '读取工程', `${Math.round(meta.percent)}%`),
  });
  const manifestFile = zip.file('manifest.json');
  if (!manifestFile) throw new Error('不是 HANGAR 工程文件：缺少 manifest.json');
  const manifest = JSON.parse(await manifestFile.async('string'));
  if (manifest.format !== PROJECT_FORMAT) throw new Error('工程格式不匹配');
  if (!manifest.geometry?.position || !manifest.geometry?.uv) {
    throw new Error('工程缺少模型几何数据');
  }

  const readPart = async (info) => {
    const entry = zip.file(info.file);
    if (!entry) throw new Error(`工程缺少文件：${info.file}`);
    const bytes = new Uint8Array(await entry.async('arraybuffer'));
    return gunzipBytes(bytes, info.compressed);
  };

  const geometry = new THREE.BufferGeometry();
  const positionBytes = await readPart(manifest.geometry.position);
  report(onProgress, 25, '读取几何体', '位置');
  const positionArray = new Float32Array(
    positionBytes.buffer,
    positionBytes.byteOffset,
    positionBytes.byteLength / 4,
  );
  const normalBytes = await readPart(manifest.geometry.normal);
  report(onProgress, 38, '读取几何体', '法线');
  const normalArray = new Float32Array(
    normalBytes.buffer,
    normalBytes.byteOffset,
    normalBytes.byteLength / 4,
  );
  const uvBytes = await readPart(manifest.geometry.uv);
  report(onProgress, 50, '读取几何体', 'UV');
  const uvArray = new Float32Array(uvBytes.buffer, uvBytes.byteOffset, uvBytes.byteLength / 4);
  const indexBytes = await readPart(manifest.geometry.index);
  report(onProgress, 62, '读取几何体', '索引');
  const indexArray = new Uint32Array(
    indexBytes.buffer,
    indexBytes.byteOffset,
    indexBytes.byteLength / 4,
  );
  geometry.setAttribute('position', new THREE.BufferAttribute(positionArray, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normalArray, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvArray, 2));
  geometry.setIndex(new THREE.BufferAttribute(indexArray, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.name = 'HangarPaintMesh';

  let faceParts = null;
  if (manifest.faceParts?.file) {
    const partBytes = await readPart(manifest.faceParts);
    faceParts = new Uint32Array(
      partBytes.buffer,
      partBytes.byteOffset,
      partBytes.byteLength / 4,
    );
  }

  let chartMask = null;
  if (manifest.mask?.file) {
    const maskBytes = await readPart(manifest.mask);
    chartMask = unpackMask(maskBytes, manifest.mask.pixelCount || manifest.textureSize ** 2);
  }

  const layerCanvases = [];
  const layerMeta = Array.isArray(manifest.layers) ? manifest.layers : [];
  for (let i = 0; i < layerMeta.length; i += 1) {
    report(
      onProgress,
      68 + (i / Math.max(1, layerMeta.length)) * 25,
      '恢复图层',
      `${i + 1}/${layerMeta.length} · ${layerMeta[i].name}`,
    );
    const entry = zip.file(`layers/${String(i).padStart(3, '0')}.png`);
    if (!entry) throw new Error(`工程缺少图层 ${i + 1}`);
    const blob = await entry.async('blob');
    layerCanvases.push(await blobToCanvas(blob, manifest.textureSize || 4096));
  }

  const decals = [];
  for (const entry of manifest.decals || []) {
    if (!entry?.file) continue;
    report(onProgress, 94, '恢复贴花', entry.name || '贴花');
    const decalFile = zip.file(entry.file);
    if (!decalFile) continue;
    const blob = await decalFile.async('blob');
    const decoded = await decodeDecalImage(blob);
    decals.push({
      ...entry,
      image: decoded.image,
      imageSrc: decoded.url,
    });
  }

  const stats = {
    ...(manifest.model?.stats || {}),
    sourceTriangles:
      manifest.model?.stats?.sourceTriangles || Math.floor(indexArray.length / 3),
    finalTriangles: Math.floor(indexArray.length / 3),
    textureSize: manifest.textureSize || 4096,
  };
  let partGeometries = null;
  if (manifest.partGeometries?.file) {
    const entry = zip.file(manifest.partGeometries.file);
    if (entry) {
      try {
        partGeometries = JSON.parse(await entry.async('string'));
      } catch (error) {
        console.warn('[HANGAR] Could not read part geometries:', error);
      }
    }
  }
  const model = {
    geometry,
    partGeometries,
    textureSize: manifest.textureSize || 4096,
    chartMask,
    stats,
    name: manifest.model?.name || manifest.projectName || '涂装工程',
    format: manifest.model?.format || 'PROJECT',
    fileSize: manifest.model?.fileSize || 0,
    sourceTransform: manifest.model?.sourceTransform || null,
    parts: manifest.model?.parts || [],
    faceParts,
    baseCanvas: layerCanvases[0] || null,
  };

  report(onProgress, 98, '完成', '工程已载入');
  return {
    model,
    layerCanvases,
    layers: layerMeta,
    activeIndex: Math.max(
      0,
      Math.min(layerMeta.length - 1, manifest.activeLayerIndex || 0),
    ),
    settings: manifest.settings || {},
    camera: manifest.camera || null,
    decals,
    projectName: manifest.projectName || model.name,
    manifest,
  };
}
