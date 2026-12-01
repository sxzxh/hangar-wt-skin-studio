import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import { unwrapGeometryAsync } from './unwrap-client.js';
import { baseName, fileExtension, stripExtension, wait } from './ui.js';

const MODEL_EXTENSIONS = ['glb', 'gltf', 'obj', 'stl'];
const SMOOTH_DOT_THRESHOLD = Math.cos((48 * Math.PI) / 180);
const DEFAULT_TEXTURE_SIZE = 4096;
const textDecoder = new TextDecoder();

function cleanDisplayName(value) {
  return String(value || '')
    .replace(/[\u200b-\u200d\u2060\ufeff]/gi, '')
    .replace(/[\u0000-\u001f]/g, '')
    .trim();
}

function noop() {}

function report(options, progress, phase, detail) {
  try {
    options?.onProgress?.({ progress, phase, detail });
  } catch {
    /* UI callback errors should never break an import */
  }
}

function chooseEntryFile(files) {
  const candidates = files.filter((file) =>
    MODEL_EXTENSIONS.includes(fileExtension(file.name)),
  );
  if (!candidates.length) {
    throw new Error('没有找到可导入的模型。支持 STL、OBJ、GLTF 与 GLB。');
  }
  const priority = ['glb', 'gltf', 'obj', 'stl'];
  candidates.sort((a, b) => {
    const ai = priority.indexOf(fileExtension(a.name));
    const bi = priority.indexOf(fileExtension(b.name));
    if (ai !== bi) return ai - bi;
    return 0;
  });
  return candidates[0];
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizeResourceKey(value) {
  let key = safeDecode(String(value || ''))
    .replace(/\\/g, '/')
    .replace(/[?#].*$/, '')
    .replace(/^[a-z]+:\/\/[^/]+\//i, '')
    .replace(/^\.?\//, '');
  return key.toLowerCase();
}

function createFileContext(files) {
  const urlMap = new Map();
  const urls = [];
  const byBaseName = new Map();

  files.forEach((file) => {
    const url = URL.createObjectURL(file);
    urls.push(url);
    byBaseName.set(file.name.toLowerCase(), file);
    const relativePath = file.relativePath || file.webkitRelativePath || '';
    const keys = new Set([
      file.name,
      baseName(file.name),
      relativePath,
      baseName(relativePath),
      `.${file.name}`,
      `./${file.name}`,
    ]);
    for (const key of keys) {
      if (!key) continue;
      const normalized = normalizeResourceKey(key);
      if (normalized && !urlMap.has(normalized)) urlMap.set(normalized, url);
    }
  });

  function resolveUrl(url) {
    if (!url || /^(data:|blob:|https?:)/i.test(url)) {
      if (/^blob:/i.test(url)) return url;
      return url;
    }
    const normalized = normalizeResourceKey(url);
    if (urlMap.has(normalized)) return urlMap.get(normalized);
    const basename = normalizeResourceKey(baseName(normalized));
    if (urlMap.has(basename)) return urlMap.get(basename);
    return url;
  }

  function findFile(name) {
    const target = normalizeResourceKey(baseName(name));
    return byBaseName.get(target) || null;
  }

  function dispose() {
    urls.forEach((url) => URL.revokeObjectURL(url));
  }

  return { files, urlMap, resolveUrl, findFile, dispose };
}

function textFile(file) {
  return file.text ? file.text() : new Response(file).text();
}

function arrayBufferFile(file) {
  return file.arrayBuffer ? file.arrayBuffer() : new Response(file).arrayBuffer();
}

function createLoadingManager(context) {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => context.resolveUrl(url));
  manager.onError = (url) => console.warn('[HANGAR] Resource failed to load:', url);
  try {
    manager.addHandler(/\.tga$/i, new TGALoader(manager));
  } catch (error) {
    console.warn('[HANGAR] TGA loader registration failed:', error);
  }
  return manager;
}

function findMtlFile(files, objText, context) {
  const mtlFiles = files.filter((file) => /\.mtl$/i.test(file.name));
  if (!mtlFiles.length) return null;
  const mtlNames = [];
  const regex = /^\s*mtllib\s+(.+?)\s*$/gim;
  let match;
  while ((match = regex.exec(objText))) {
    mtlNames.push(match[1].trim());
  }
  for (const name of mtlNames) {
    const direct = context.findFile(name);
    if (direct) return direct;
    const byBasename = mtlFiles.find(
      (file) => normalizeResourceKey(baseName(file.name)) === normalizeResourceKey(baseName(name)),
    );
    if (byBasename) return byBasename;
  }
  return mtlFiles[0];
}

function waitForTextures(manager, timeout = 6000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      manager.onLoad = null;
      resolve();
    };
    manager.onLoad = finish;
    const timer = setTimeout(finish, timeout);
    // If MTLLoader had no textures to request, do not wait for the timeout.
    setTimeout(() => {
      if (manager.itemsTotal === 0) {
        clearTimeout(timer);
        finish();
      }
    }, 80);
  });
}

async function loadObj(sceneData, entry, context, options) {
  const objText = await textFile(entry);
  const mtlFile = findMtlFile(context.files, objText, context);
  let materials = null;
  const warnings = [];
  if (mtlFile) {
    try {
      const manager = createLoadingManager(context);
      const mtlLoader = new MTLLoader(manager);
      mtlLoader.setResourcePath('');
      const mtlText = await textFile(mtlFile);
      materials = mtlLoader.parse(mtlText, '');
      if (/\.dds\b/i.test(mtlText)) {
        warnings.push('检测到 DDS 贴图：DDS 暂不支持 CPU 烘焙，请先转换为 PNG / TGA 后重新导入。');
      }
      materials.preload();
      await waitForTextures(manager);
      for (const [name, info] of Object.entries(materials.materialsInfo || {})) {
        const material = materials.materials?.[name];
        if (!material) continue;
        let diffuseName = '';
        for (const [key, value] of Object.entries(info || {})) {
          if (key.toLowerCase() === 'map_kd') {
            diffuseName = Array.isArray(value) ? value[0] : value;
            break;
          }
        }
        if (diffuseName) {
          material.userData = {
            ...(material.userData || {}),
            hangarDiffuseName: String(diffuseName),
          };
        }
      }
    } catch (error) {
      console.warn('[HANGAR] MTL parse failed:', error);
      warnings.push(`MTL 材质加载失败，已使用默认材质：${error.message}`);
      materials = null;
    }
  } else {
    warnings.push('未找到 MTL 材质文件，模型将以默认金属漆面导入。');
  }
  if (materials) {
    const mtlNames = new Set(Object.keys(materials.materialsInfo || {}));
    const usedNames = new Set();
    const regex = /^\s*usemtl\s+(.+?)\s*$/gim;
    let match;
    while ((match = regex.exec(objText))) usedNames.add(match[1].trim());
    const missing = [...usedNames].filter((name) => !mtlNames.has(name));
    if (missing.length) {
      warnings.push(`OBJ 引用的材质「${missing[0]}」在 MTL 中不存在，将使用默认外观。`);
    }
  }
  const manager = createLoadingManager(context);
  const loader = new OBJLoader(manager);
  if (materials) loader.setMaterials(materials);
  const group = loader.parse(objText);
  sceneData.warnings.push(...warnings);
  return group;
}

async function loadGltf(entry, context) {
  const manager = createLoadingManager(context);
  const loader = new GLTFLoader(manager);
  const extension = fileExtension(entry.name);
  let data;
  if (extension === 'gltf') {
    data = await textFile(entry);
  } else {
    data = await arrayBufferFile(entry);
  }
  try {
    const gltf = await loader.parseAsync(data, '');
    return gltf.scene || gltf.scenes?.[0];
  } catch (error) {
    const message = String(error?.message || error);
    if (/draco|ktx|meshopt|compressed/i.test(message)) {
      throw new Error(
        '这个 GLTF/GLB 使用了压缩扩展（Draco / KTX2 / Meshopt）。请在导出时关闭压缩后重试。',
      );
    }
    throw new Error(`GLTF 解析失败：${message}`);
  }
}

async function loadStl(entry) {
  const buffer = await arrayBufferFile(entry);
  const geometry = new STLLoader().parse(buffer);
  if (!geometry.getAttribute('position')?.count) {
    throw new Error('STL 中没有可用的三角面');
  }
  const material = new THREE.MeshStandardMaterial({
    color: 0x878c82,
    roughness: 0.68,
    metalness: 0.08,
  });
  return new THREE.Mesh(geometry, material);
}

/**
 * Parse files into a Three.js Group plus metadata.
 */
async function loadSceneFromFiles(files, options = {}) {
  const entry = chooseEntryFile(files);
  const format = fileExtension(entry.name).toUpperCase();
  const context = createFileContext(files);
  const sceneData = {
    warnings: [],
    format,
    entry,
    name: stripExtension(entry.name),
    fileSize: entry.size,
  };

  report(options, 3, '读取文件', `解析 ${entry.name}`);
  let scene;
  try {
    if (format === 'STL') {
      scene = await loadStl(entry, context);
    } else if (format === 'OBJ') {
      scene = await loadObj(sceneData, entry, context, options);
    } else if (format === 'GLTF' || format === 'GLB') {
      scene = await loadGltf(entry, context);
    } else {
      throw new Error(`不支持的模型格式：${format}`);
    }
  } catch (error) {
    context.dispose();
    throw error;
  }

  if (!scene) {
    context.dispose();
    throw new Error('模型文件内容为空');
  }
  scene.updateMatrixWorld(true);
  return { scene, context, sceneData };
}

/** Disposes the loaded source scene once baked data has been extracted. */
function disposeScene(root) {
  root.traverse((object) => {
    if (object.geometry) object.geometry.dispose?.();
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      for (const value of Object.values(material)) {
        if (value?.isTexture) value.dispose?.();
      }
      material.dispose?.();
    }
  });
}

function collectDrawCalls(scene) {
  const calls = [];
  const materials = [];
  const parts = [];
  const materialLookup = new Map();
  const partLookup = new Map();
  let triangleTotal = 0;
  let meshCount = 0;

  const materialIndexFor = (material) => {
    if (!material) material = new THREE.MeshStandardMaterial({ color: 0x8b8f86 });
    if (materialLookup.has(material)) return materialLookup.get(material);
    const color = material.color?.isColor
      ? `#${material.color.getHexString(THREE.SRGBColorSpace)}`
      : '#8b8f86';
    const entry = {
      source: material,
      name: material.name || `材质 ${materials.length + 1}`,
      color,
      map: material.map || null,
      diffuseName: material.userData?.hangarDiffuseName || '',
      opacity: material.opacity ?? 1,
      sampler: null,
    };
    materialLookup.set(material, materials.length);
    materials.push(entry);
    return materials.length - 1;
  };

  const authoredNames = new Set();
  scene.traverse((object) => {
    if (!object.isMesh) return;
    const name = cleanDisplayName(object.name) || cleanDisplayName(object.parent?.name);
    if (name) authoredNames.add(name);
  });

  scene.traverse((object) => {
    if (!object.isMesh || !object.geometry) return;
    meshCount += 1;
    let sourceName =
      cleanDisplayName(object.name) ||
      cleanDisplayName(object.parent?.name) ||
      `部件 ${parts.length + 1}`;
    // glTF may split one Blender object into primitives named Object_1,
    // Object_2 while their parent group keeps the authored object name.
    const parentName = cleanDisplayName(object.parent?.name);
    if (
      parentName &&
      parentName !== 'Scene' &&
      sourceName.startsWith(parentName) &&
      sourceName !== parentName
    ) {
      sourceName = parentName;
    }
    // OBJ/GLTF importers may split one Blender object into several meshes or
    // material groups that all carry the same object name. Blender's outliner
    // still shows one object, so merge them by authored object name.
    let partIndex = partLookup.get(sourceName);
    if (partIndex === undefined) {
      partIndex = parts.length;
      partLookup.set(sourceName, partIndex);
      parts.push({
        id: partIndex,
        name: sourceName,
        faceCount: 0,
        materialIndices: [],
      });
    }
    const geometry = object.geometry;
    const position = geometry.getAttribute('position');
    if (!position?.count) return;
    const index = geometry.getIndex();
    const totalCount = index ? index.count : position.count;
    const drawStart = Math.max(0, geometry.drawRange?.start || 0);
    const drawCount = Number.isFinite(geometry.drawRange?.count)
      ? geometry.drawRange.count
      : totalCount;
    const rangeEnd = Math.min(totalCount, drawStart + drawCount);
    const groups =
      geometry.groups?.length > 0
        ? geometry.groups
        : [{ start: drawStart, count: rangeEnd - drawStart, materialIndex: 0 }];

    for (const group of groups) {
      const start = Math.max(drawStart, group.start || 0);
      const end = Math.min(rangeEnd, (group.start || 0) + (group.count || 0));
      const count = end - start;
      if (count < 3) continue;
      let material;
      if (Array.isArray(object.material)) {
        material = object.material[group.materialIndex ?? 0] || object.material[0];
      } else {
        material = object.material;
      }
      const materialIndex = materialIndexFor(material);
      const triangleCount = Math.floor(count / 3);
      if (triangleCount <= 0) continue;
      if (!parts[partIndex].materialIndices.includes(materialIndex)) {
        parts[partIndex].materialIndices.push(materialIndex);
      }
      calls.push({ object, geometry, index, start, count, materialIndex, partIndex });
      triangleTotal += triangleCount;
    }
  });

  const nameCounts = new Map();
  for (const part of parts) {
    const key = part.name.toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
  }
  const seen = new Map();
  for (const part of parts) {
    const key = part.name.toLowerCase();
    if (nameCounts.get(key) > 1) {
      const count = (seen.get(key) || 0) + 1;
      seen.set(key, count);
      part.name = `${part.name} #${count}`;
    }
  }

  return { calls, materials, parts, triangleTotal, meshCount };
}

/**
 * Flatten a Three.js scene to a triangle soup, normalize its scale, and retain
 * per-face source material and UV information for the atlas baker.
 */
function splitPartsByMaterial({ parts, partIndices, materialIndices, materials, faceCount }) {
  const partMaterials = new Map();
  for (let face = 0; face < faceCount; face += 1) {
    const part = partIndices[face];
    if (!partMaterials.has(part)) partMaterials.set(part, new Set());
    partMaterials.get(part).add(materialIndices[face]);
  }
  const needsSplit = [...partMaterials.values()].some((set) => set.size > 1);
  if (!needsSplit) return { parts, partIndices };

  const lookup = new Map();
  const nextParts = [];
  const nextIndices = new Uint32Array(faceCount);
  for (let face = 0; face < faceCount; face += 1) {
    const oldId = partIndices[face];
    const materialId = materialIndices[face];
    const key = `${oldId}:${materialId}`;
    let nextId = lookup.get(key);
    if (nextId === undefined) {
      const base = parts[oldId] || { id: oldId, name: `部件 ${oldId + 1}` };
      const material = materials[materialId];
      const suffix =
        material?.name && !/^材质\s*\d+$/.test(material.name)
          ? ` · ${material.name}`
          : '';
      nextId = nextParts.length;
      lookup.set(key, nextId);
      nextParts.push({
        ...base,
        id: nextId,
        name: `${base.name}${suffix}`,
        faceCount: 0,
        materialIndices: [],
      });
    }
    nextParts[nextId].faceCount += 1;
    nextParts[nextId].materialIndices.push(materialId);
    nextIndices[face] = nextId;
  }
  return { parts: nextParts, partIndices: nextIndices };
}

function splitPartsByConnectivity({ parts, partIndices, positions, faceCount }) {
  const facesByPart = new Map();
  for (let face = 0; face < faceCount; face += 1) {
    const part = partIndices[face];
    if (!facesByPart.has(part)) facesByPart.set(part, []);
    facesByPart.get(part).push(face);
  }
  const nextParts = [];
  const nextIndices = new Uint32Array(faceCount);
  for (const [partId, faces] of facesByPart) {
    const base = parts[partId] || { id: partId, name: `部件 ${partId + 1}` };
    if (faces.length < 180) {
      const id = nextParts.length;
      nextParts.push({ ...base, id, faceCount: faces.length });
      for (const face of faces) nextIndices[face] = id;
      continue;
    }
    const parent = new Int32Array(faces.length);
    for (let i = 0; i < faces.length; i += 1) parent[i] = i;
    const find = (value) => {
      let root = value;
      while (parent[root] !== root) root = parent[root];
      while (parent[value] !== root) {
        const next = parent[value];
        parent[value] = root;
        value = next;
      }
      return root;
    };
    const union = (a, b) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };
    const vertexOwner = new Map();
    for (let i = 0; i < faces.length; i += 1) {
      const offset = faces[i] * 9;
      for (let corner = 0; corner < 3; corner += 1) {
        const p = offset + corner * 3;
        const key = `${Math.round(positions[p] * 10000)}|${Math.round(
          positions[p + 1] * 10000,
        )}|${Math.round(positions[p + 2] * 10000)}`;
        const owner = vertexOwner.get(key);
        if (owner === undefined) vertexOwner.set(key, i);
        else union(i, owner);
      }
    }
    const groups = new Map();
    for (let i = 0; i < faces.length; i += 1) {
      const root = find(i);
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push(faces[i]);
    }
    const components = [...groups.values()].sort((a, b) => b.length - a.length);
    if (components.length === 1) {
      const id = nextParts.length;
      nextParts.push({ ...base, id, faceCount: faces.length });
      for (const face of faces) nextIndices[face] = id;
      continue;
    }
    const boxes = components.map((group) => {
      const box = {
        min: [Infinity, Infinity, Infinity],
        max: [-Infinity, -Infinity, -Infinity],
      };
      for (const face of group) {
        const offset = face * 9;
        for (let corner = 0; corner < 3; corner += 1) {
          for (let axis = 0; axis < 3; axis += 1) {
            const value = positions[offset + corner * 3 + axis];
            if (value < box.min[axis]) box.min[axis] = value;
            if (value > box.max[axis]) box.max[axis] = value;
          }
        }
      }
      return box;
    });
    const partBox = boxes.reduce(
      (box, item) => ({
        min: box.min.map((value, axis) => Math.min(value, item.min[axis])),
        max: box.max.map((value, axis) => Math.max(value, item.max[axis])),
      }),
      { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] },
    );
    const diagonal = Math.hypot(
      partBox.max[0] - partBox.min[0],
      partBox.max[1] - partBox.min[1],
      partBox.max[2] - partBox.min[2],
    );
    const gap = Math.max(0.004, diagonal * 0.012);
    const clusterParent = new Int32Array(components.length);
    for (let i = 0; i < components.length; i += 1) clusterParent[i] = i;
    const clusterFind = (value) => {
      let root = value;
      while (clusterParent[root] !== root) root = clusterParent[root];
      while (clusterParent[value] !== root) {
        const next = clusterParent[value];
        clusterParent[value] = root;
        value = next;
      }
      return root;
    };
    const clusterUnion = (a, b) => {
      const ra = clusterFind(a);
      const rb = clusterFind(b);
      if (ra !== rb) clusterParent[rb] = ra;
    };
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i];
        const b = boxes[j];
        let overlap = true;
        for (let axis = 0; axis < 3; axis += 1) {
          if (a.max[axis] + gap < b.min[axis] || b.max[axis] + gap < a.min[axis]) {
            overlap = false;
            break;
          }
        }
        if (overlap) clusterUnion(i, j);
      }
    }
    let clusters = new Map();
    for (let i = 0; i < components.length; i += 1) {
      const root = clusterFind(i);
      if (!clusters.has(root)) clusters.set(root, { faces: [], box: boxes[i] });
      const cluster = clusters.get(root);
      cluster.faces.push(...components[i]);
      cluster.box = {
        min: cluster.box.min.map((value, axis) => Math.min(value, boxes[i].min[axis])),
        max: cluster.box.max.map((value, axis) => Math.max(value, boxes[i].max[axis])),
      };
    }
    let clusterList = [...clusters.values()];
    while (clusterList.length > 8) {
      clusterList.sort((a, b) => a.faces.length - b.faces.length);
      const [smallest] = clusterList.splice(0, 1);
      let best = 0;
      let bestDistance = Infinity;
      for (let i = 0; i < clusterList.length; i += 1) {
        const center = clusterList[i].box;
        const distance = Math.hypot(
          (center.min[0] + center.max[0]) / 2 -
            (smallest.box.min[0] + smallest.box.max[0]) / 2,
          (center.min[1] + center.max[1]) / 2 -
            (smallest.box.min[1] + smallest.box.max[1]) / 2,
          (center.min[2] + center.max[2]) / 2 -
            (smallest.box.min[2] + smallest.box.max[2]) / 2,
        );
        if (distance < bestDistance) {
          bestDistance = distance;
          best = i;
        }
      }
      clusterList[best].faces.push(...smallest.faces);
      clusterList[best].box = {
        min: clusterList[best].box.min.map((value, axis) =>
          Math.min(value, smallest.box.min[axis]),
        ),
        max: clusterList[best].box.max.map((value, axis) =>
          Math.max(value, smallest.box.max[axis]),
        ),
      };
    }
    clusterList.sort((a, b) => b.faces.length - a.faces.length);
    clusterList.forEach((cluster, index) => {
      const id = nextParts.length;
      nextParts.push({
        ...base,
        id,
        name:
          clusterList.length > 1 ? `${base.name} · 块 ${index + 1}` : base.name,
        faceCount: cluster.faces.length,
      });
      for (const face of cluster.faces) nextIndices[face] = id;
    });
  }
  return { parts: nextParts, partIndices: nextIndices };
}

function flattenScene(scene) {
  scene.updateMatrixWorld(true);
  const { calls, materials, parts, triangleTotal, meshCount } = collectDrawCalls(scene);
  if (!triangleTotal) throw new Error('模型中没有可绘制的三角面');

  const positions = new Float32Array(triangleTotal * 9);
  const uvs = new Float32Array(triangleTotal * 6);
  const materialIndices = new Uint32Array(triangleTotal);
  const partIndices = new Uint32Array(triangleTotal);
  const partFaceCounts = new Uint32Array(parts.length);
  let faceCount = 0;
  let sourceHasUv = false;
  let missingUvFaces = 0;

  const world = new THREE.Matrix4();
  const vecA = new THREE.Vector3();
  const vecB = new THREE.Vector3();
  const vecC = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const normal = new THREE.Vector3();
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const call of calls) {
    const { object, geometry, index, start, count, materialIndex, partIndex } = call;
    const positionAttr = geometry.getAttribute('position');
    const uvAttr = geometry.getAttribute('uv');
    if (uvAttr) sourceHasUv = true;
    world.copy(object.matrixWorld);

    const end = start + count;
    for (let cursor = start; cursor + 2 < end; cursor += 3) {
      const ia = index ? index.getX(cursor) : cursor;
      const ib = index ? index.getX(cursor + 1) : cursor + 1;
      const ic = index ? index.getX(cursor + 2) : cursor + 2;
      if (ia >= positionAttr.count || ib >= positionAttr.count || ic >= positionAttr.count) continue;
      vecA.fromBufferAttribute(positionAttr, ia).applyMatrix4(world);
      vecB.fromBufferAttribute(positionAttr, ib).applyMatrix4(world);
      vecC.fromBufferAttribute(positionAttr, ic).applyMatrix4(world);
      if (
        !Number.isFinite(vecA.x) || !Number.isFinite(vecA.y) || !Number.isFinite(vecA.z) ||
        !Number.isFinite(vecB.x) || !Number.isFinite(vecB.y) || !Number.isFinite(vecB.z) ||
        !Number.isFinite(vecC.x) || !Number.isFinite(vecC.y) || !Number.isFinite(vecC.z)
      ) {
        continue;
      }
      ab.subVectors(vecB, vecA);
      ac.subVectors(vecC, vecA);
      normal.crossVectors(ab, ac);
      if (normal.lengthSq() < 1e-14) continue;

      const base = faceCount * 9;
      positions[base] = vecA.x;
      positions[base + 1] = vecA.y;
      positions[base + 2] = vecA.z;
      positions[base + 3] = vecB.x;
      positions[base + 4] = vecB.y;
      positions[base + 5] = vecB.z;
      positions[base + 6] = vecC.x;
      positions[base + 7] = vecC.y;
      positions[base + 8] = vecC.z;

      minX = Math.min(minX, vecA.x, vecB.x, vecC.x);
      minY = Math.min(minY, vecA.y, vecB.y, vecC.y);
      minZ = Math.min(minZ, vecA.z, vecB.z, vecC.z);
      maxX = Math.max(maxX, vecA.x, vecB.x, vecC.x);
      maxY = Math.max(maxY, vecA.y, vecB.y, vecC.y);
      maxZ = Math.max(maxZ, vecA.z, vecB.z, vecC.z);

      const uvBase = faceCount * 6;
      if (uvAttr) {
        uvs[uvBase] = uvAttr.getX(ia);
        uvs[uvBase + 1] = uvAttr.getY(ia);
        uvs[uvBase + 2] = uvAttr.getX(ib);
        uvs[uvBase + 3] = uvAttr.getY(ib);
        uvs[uvBase + 4] = uvAttr.getX(ic);
        uvs[uvBase + 5] = uvAttr.getY(ic);
      } else {
        missingUvFaces += 1;
      }
      materialIndices[faceCount] = materialIndex;
      partIndices[faceCount] = partIndex;
      partFaceCounts[partIndex] += 1;
      faceCount += 1;
    }
  }

  if (!faceCount) throw new Error('模型中没有有效的三角面');

  const dims = {
    x: maxX - minX || 1,
    y: maxY - minY || 1,
    z: maxZ - minZ || 1,
  };
  const maxDim = Math.max(dims.x, dims.y, dims.z) || 1;
  const scale = 2.45 / maxDim;
  const centerX = (minX + maxX) / 2;
  const centerZ = (minZ + maxZ) / 2;

  const usedPositions = positions.subarray(0, faceCount * 9);
  for (let i = 0; i < usedPositions.length; i += 3) {
    usedPositions[i] = (usedPositions[i] - centerX) * scale;
    usedPositions[i + 1] = (usedPositions[i + 1] - minY) * scale;
    usedPositions[i + 2] = (usedPositions[i + 2] - centerZ) * scale;
  }

  // Blender keeps one object per imported mesh/group. Do not split an object
  // by material or by connectivity: material splits create artificial duplicate
  // "objects" that do not exist in the Blender outliner.
  return {
    positions: usedPositions,
    uvs: uvs.subarray(0, faceCount * 6),
    materialIndices: materialIndices.subarray(0, faceCount),
    materials,
    parts: parts.map((part, index) => ({
      ...part,
      faceCount: partFaceCounts[index],
    })),
    partIndices: partIndices.subarray(0, faceCount),
    faceCount,
    meshCount,
    sourceHasUv,
    sourceHasAllUvs: sourceHasUv && missingUvFaces === 0,
    originalDimensions: dims,
    normalizedScale: scale,
    normalization: {
      center: [centerX, minY, centerZ],
      scale,
    },
  };
}

function largestMaterialTextureName(source) {
  if (!source?.materials?.length) return '';
  const counts = new Uint32Array(source.materials.length);
  for (let face = 0; face < source.faceCount; face += 1) {
    const index = source.materialIndices[face];
    if (index < counts.length) counts[index] += 1;
  }
  let best = '';
  let bestCount = 0;
  for (let index = 0; index < source.materials.length; index += 1) {
    if (counts[index] <= bestCount) continue;
    const name = source.materials[index]?.diffuseName;
    if (!name) continue;
    best = name;
    bestCount = counts[index];
  }
  return best;
}

/**
 * Distinguish aircraft from tanks before applying the body-panel extraction.
 * Tank models need the turret, gun, tracks and wheels, so a "largest material"
 * extraction would incorrectly leave only the hull.
 */
function detectVehicleKind(source, meta = {}) {
  const text = [
    meta.name || '',
    ...(source.parts || []).map((part) => part.name || ''),
    ...(source.materials || []).map(
      (material) => `${material.name || ''} ${material.diffuseName || ''}`,
    ),
  ]
    .join(' ')
    .toLowerCase();
  const tankPattern =
    /(?:^|[^a-z])(turret|tracks?|treads?|roadwheels?|sprocket|idler|chassis|hull|suspension|panzer)(?=[^a-z]|$)|坦克|履带|炮塔|车体|底盘/gi;
  const aircraftPattern =
    /(?:^|[^a-z])(wings?|fuselage|tail|stabilizer|rudder|aileron|flaps?|canopy|cockpit|airframe|propeller|jet|missile|pylon)(?=[^a-z]|$)|机翼|机身|尾翼|座舱|导弹|挂架|进气道/gi;
  const helicopterPattern =
    /(rotor|rotorhead|rotors|helicopter|chopper|tailboom|旋翼|直升机|尾桨|主旋翼|桨毂)/gi;
  const shipPattern =
    /(?:^|[^a-z])(warship|destroyer|cruiser|battleship|carrier|frigate|submarine|naval|deck|funnel|superstructure|barbette|magazine|bulkhead|舰船|军舰|驱逐舰|巡洋舰|战列舰|航空母舰|舰桥|甲板|船体|螺旋桨|炮座|弹药库)/gi;
  const tankScore = (text.match(tankPattern) || []).length;
  const aircraftScore = (text.match(aircraftPattern) || []).length;
  const helicopterScore = (text.match(helicopterPattern) || []).length;
  const shipScore = (text.match(shipPattern) || []).length;
  if (helicopterScore > 0) return 'helicopter';
  if (shipScore > 0 && (shipScore >= 2 || /舰|naval|ship|destroyer|cruiser|battleship|carrier|frigate|submarine/i.test(text))) {
    return 'ship';
  }
  if (tankScore && !aircraftScore) return 'tank';
  if (aircraftScore && !tankScore) return 'aircraft';
  if (tankScore > aircraftScore * 2) return 'tank';
  if (aircraftScore > tankScore * 2) return 'aircraft';
  return tankScore ? 'tank' : aircraftScore ? 'aircraft' : 'unknown';
}

const BODY_EXCLUDE_PATTERN =
  /(interior|seat|cockpit|inside|glass|canopy|missile|pylon|launcher|wheel|tyre|tire|gear|nozzle)/i;

function materialDiffuseLabel(material) {
  const map = material?.map;
  return String(
    material?.diffuseName ||
      map?.name ||
      map?.image?.currentSrc ||
      map?.image?.src ||
      material?.source?.name ||
      material?.name ||
      '',
  );
}

function sameDiffuseTexture(a, b) {
  if (!a || !b) return false;
  if (a === b || a.image === b.image) return true;
  const aSrc = a.image?.currentSrc || a.image?.src;
  const bSrc = b.image?.currentSrc || b.image?.src;
  return Boolean(aSrc && bSrc && aSrc === bSrc);
}

/**
 * Extract the dominant airframe material only, preserving its original UVs and
 * texture. Cockpit interiors, seats, weapons and other auxiliary materials stay
 * out of the skin so the result matches a War Thunder body-skin template.
 */
function extractBodyOnlySource(source) {
  if (!source || source.materials.length < 2) return null;
  const counts = new Uint32Array(source.materials.length);
  for (let face = 0; face < source.faceCount; face += 1) {
    const material = source.materialIndices[face];
    if (material < counts.length) counts[material] += 1;
  }

  let primary = -1;
  let primaryFaces = 0;
  for (let index = 0; index < source.materials.length; index += 1) {
    if (!counts[index]) continue;
    const material = source.materials[index];
    if (!material.map) continue;
    const label = materialDiffuseLabel(material);
    if (BODY_EXCLUDE_PATTERN.test(label)) continue;
    if (counts[index] > primaryFaces) {
      primary = index;
      primaryFaces = counts[index];
    }
  }
  if (primary < 0) {
    for (let index = 0; index < source.materials.length; index += 1) {
      if (counts[index] > primaryFaces) {
        primary = index;
        primaryFaces = counts[index];
      }
    }
  }
  if (primary < 0) return null;

  const primaryMaterial = source.materials[primary];
  const keepMaterials = new Set();
  for (let index = 0; index < source.materials.length; index += 1) {
    if (!counts[index]) continue;
    if (index === primary || sameDiffuseTexture(source.materials[index].map, primaryMaterial.map)) {
      keepMaterials.add(index);
    }
  }

  const keptFaces = [];
  for (let face = 0; face < source.faceCount; face += 1) {
    if (keepMaterials.has(source.materialIndices[face])) keptFaces.push(face);
  }
  if (!keptFaces.length) return null;

  const outputCount = keptFaces.length;
  const positions = new Float32Array(outputCount * 9);
  const uvs = new Float32Array(outputCount * 6);
  const materialIndices = new Uint32Array(outputCount);
  const partIndices = new Uint32Array(outputCount);
  const partMap = new Map();
  const parts = [];
  for (let out = 0; out < outputCount; out += 1) {
    const face = keptFaces[out];
    positions.set(source.positions.subarray(face * 9, face * 9 + 9), out * 9);
    uvs.set(source.uvs.subarray(face * 6, face * 6 + 6), out * 6);
    materialIndices[out] = 0;
    const oldPart = source.partIndices[face] ?? 0;
    let newPart = partMap.get(oldPart);
    if (newPart === undefined) {
      const original = source.parts[oldPart] || {
        name: `部件 ${oldPart + 1}`,
        faceCount: 0,
      };
      newPart = parts.length;
      partMap.set(oldPart, newPart);
      parts.push({
        ...original,
        id: newPart,
        faceCount: 0,
        materialIndices: [0],
      });
    }
    partIndices[out] = newPart;
    parts[newPart].faceCount += 1;
  }

  let uvMin = Infinity;
  let uvMax = -Infinity;
  let uvOutOfRange = 0;
  for (let i = 0; i < uvs.length; i += 1) {
    const value = uvs[i];
    if (!Number.isFinite(value) || value < -0.002 || value > 1.002) uvOutOfRange += 1;
    if (value < uvMin) uvMin = value;
    if (value > uvMax) uvMax = value;
  }
  // Game-ripped body UVs are often mirrored into negative coordinates. With a
  // repeating body texture that is equivalent to wrapping into [0,1), and
  // wrapping lets us keep the authored body layout instead of re-unwrapping it.
  for (let i = 0; i < uvs.length; i += 1) {
    let value = uvs[i];
    if (!Number.isFinite(value)) value = 0;
    value %= 1;
    if (value < 0) value += 1;
    uvs[i] = value;
  }

  const filtered = {
    ...source,
    positions,
    uvs,
    materialIndices,
    materials: [{ ...primaryMaterial, sampler: null }],
    parts,
    partIndices,
    faceCount: outputCount,
    sourceHasUv: true,
    // The original source may contain auxiliary materials without UVs; after
    // filtering we only keep the textured body material, so completeness must
    // be recomputed for the retained faces.
    sourceHasAllUvs: Boolean(primaryMaterial.map),
  };
  return {
    source: filtered,
    info: {
      faceCount: outputCount,
      excludedFaces: source.faceCount - outputCount,
      materialCount: 1,
      primaryMaterial: primaryMaterial.name || '主材质',
      primaryTexture: materialDiffuseLabel(primaryMaterial),
      primaryTextureName: primaryMaterial.diffuseName || '',
      parts: parts.length,
      uvMin,
      uvMax,
      uvOutOfRange,
    },
  };
}

/** Weld coincident vertices for xatlas topology while keeping a face map. */
function weldVertices(facePositions, faceCount) {
  const tolerance = 5e-5;
  const inv = 1 / tolerance;
  const vertexLookup = new Map();
  const weldedPositions = [];
  const faceVertices = new Uint32Array(faceCount * 3);
  const qx = (value) => Math.round(value * inv);

  let cursor = 0;
  for (let face = 0; face < faceCount; face += 1) {
    for (let corner = 0; corner < 3; corner += 1) {
      const sourceIndex = face * 9 + corner * 3;
      const x = facePositions[sourceIndex];
      const y = facePositions[sourceIndex + 1];
      const z = facePositions[sourceIndex + 2];
      const key = `${qx(x)},${qx(y)},${qx(z)}`;
      let vertexIndex = vertexLookup.get(key);
      if (vertexIndex === undefined) {
        vertexIndex = weldedPositions.length / 3;
        vertexLookup.set(key, vertexIndex);
        weldedPositions.push(x, y, z);
      }
      faceVertices[cursor] = vertexIndex;
      cursor += 1;
    }
  }

  return {
    positions: new Float32Array(weldedPositions),
    faceVertices,
    vertexCount: weldedPositions.length / 3,
  };
}

function computeFaceData(welded, faceCount) {
  const normals = new Float32Array(faceCount * 3);
  const areas = new Float32Array(faceCount);
  const p = welded.positions;
  const fv = welded.faceVertices;
  const abx = [0, 0, 0];
  const acx = [0, 0, 0];

  for (let face = 0; face < faceCount; face += 1) {
    const ia = fv[face * 3] * 3;
    const ib = fv[face * 3 + 1] * 3;
    const ic = fv[face * 3 + 2] * 3;
    abx[0] = p[ib] - p[ia];
    abx[1] = p[ib + 1] - p[ia + 1];
    abx[2] = p[ib + 2] - p[ia + 2];
    acx[0] = p[ic] - p[ia];
    acx[1] = p[ic + 1] - p[ia + 1];
    acx[2] = p[ic + 2] - p[ia + 2];
    const nx = abx[1] * acx[2] - abx[2] * acx[1];
    const ny = abx[2] * acx[0] - abx[0] * acx[2];
    const nz = abx[0] * acx[1] - abx[1] * acx[0];
    const length = Math.hypot(nx, ny, nz);
    const inv = length > 0 ? 1 / length : 0;
    normals[face * 3] = nx * inv;
    normals[face * 3 + 1] = ny * inv;
    normals[face * 3 + 2] = nz * inv;
    areas[face] = length * 0.5;
  }
  return { normals, areas };
}

function buildIncidence(faceVertices, vertexCount, faceCount) {
  const counts = new Uint32Array(vertexCount + 1);
  for (let i = 0; i < faceVertices.length; i += 1) {
    counts[faceVertices[i] + 1] += 1;
  }
  for (let i = 0; i < vertexCount; i += 1) counts[i + 1] += counts[i];
  const starts = new Uint32Array(counts);
  const incident = new Uint32Array(faceCount * 3);
  const cursor = new Uint32Array(starts);
  for (let face = 0; face < faceCount; face += 1) {
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = faceVertices[face * 3 + corner];
      incident[cursor[vertex]] = face;
      cursor[vertex] += 1;
    }
  }
  return { starts, incident };
}

function buildFaceLookup(faceVertices, faceCount) {
  const lookup = new Map();
  for (let face = 0; face < faceCount; face += 1) {
    let a = faceVertices[face * 3];
    let b = faceVertices[face * 3 + 1];
    let c = faceVertices[face * 3 + 2];
    if (a > b) [a, b] = [b, a];
    if (b > c) [b, c] = [c, b];
    if (a > b) [a, b] = [b, a];
    lookup.set(`${a}:${b}:${c}`, face);
  }
  return lookup;
}

function smoothNormalAt(vertex, referenceFace, faceData, incidence) {
  const ref = referenceFace * 3;
  const nx = faceData.normals[ref];
  const ny = faceData.normals[ref + 1];
  const nz = faceData.normals[ref + 2];
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let weightTotal = 0;
  const start = incidence.starts[vertex];
  const end = incidence.starts[vertex + 1];
  for (let index = start; index < end; index += 1) {
    const face = incidence.incident[index];
    const offset = face * 3;
    const fx = faceData.normals[offset];
    const fy = faceData.normals[offset + 1];
    const fz = faceData.normals[offset + 2];
    const dot = fx * nx + fy * ny + fz * nz;
    if (dot < SMOOTH_DOT_THRESHOLD) continue;
    const weight = Math.max(dot, 0.0001) * (faceData.areas[face] || 0.000001);
    sx += fx * weight;
    sy += fy * weight;
    sz += fz * weight;
    weightTotal += weight;
  }
  if (weightTotal <= 1e-12) return [nx, ny, nz];
  const length = Math.hypot(sx, sy, sz) || 1;
  return [sx / length, sy / length, sz / length];
}

function prepareFinalGeometry({ unwrap, welded, faceData, incidence, faceLookup, source }) {
  const { uv, xrefs, indices } = unwrap;
  const outFaceCount = indices.length / 3;
  const outputPositions = [];
  const outputUvs = [];
  const outputNormals = [];
  const outputIndices = [];
  const vertexCache = new Map();
  const sourceFaceByOut = new Uint32Array(outFaceCount);
  const alignedOldUvs = new Float32Array(outFaceCount * 6);
  const sourceMaterialByOut = new Uint32Array(outFaceCount);

  const fv = welded.faceVertices;
  for (let outFace = 0; outFace < outFaceCount; outFace += 1) {
    const oa = indices[outFace * 3];
    const ob = indices[outFace * 3 + 1];
    const oc = indices[outFace * 3 + 2];
    let a = xrefs[oa];
    let b = xrefs[ob];
    let c = xrefs[oc];
    const sorted = [a, b, c].sort((m, n) => m - n);
    const key = `${sorted[0]}:${sorted[1]}:${sorted[2]}`;
    const sourceFace = faceLookup.get(key);
    if (sourceFace === undefined) {
      throw new Error('UV 展开后的三角面映射失败，请尝试重新导入模型');
    }
    sourceFaceByOut[outFace] = sourceFace;
    sourceMaterialByOut[outFace] = source.materialIndices[sourceFace];

    const srcA = fv[sourceFace * 3];
    const srcB = fv[sourceFace * 3 + 1];
    const srcC = fv[sourceFace * 3 + 2];
    const outIds = [a, b, c];
    const oldUvs = alignedOldUvs;
    for (let corner = 0; corner < 3; corner += 1) {
      const id = outIds[corner];
      let match = -1;
      if (id === srcA) match = 0;
      else if (id === srcB) match = 1;
      else if (id === srcC) match = 2;
      if (match < 0) {
        // Duplicate positions can cause identical vertex ids in a face. Use
        // the position as a fallback to find the right source corner.
        let bestDist = Infinity;
        const px = welded.positions[id * 3];
        const py = welded.positions[id * 3 + 1];
        const pz = welded.positions[id * 3 + 2];
        for (let test = 0; test < 3; test += 1) {
          const testId = fv[sourceFace * 3 + test];
          const dx = welded.positions[testId * 3] - px;
          const dy = welded.positions[testId * 3 + 1] - py;
          const dz = welded.positions[testId * 3 + 2] - pz;
          const dist = dx * dx + dy * dy + dz * dz;
          if (dist < bestDist) {
            bestDist = dist;
            match = test;
          }
        }
      }
      const sourceUvOffset = sourceFace * 6 + match * 2;
      oldUvs[outFace * 6 + corner * 2] = source.uvs[sourceUvOffset];
      oldUvs[outFace * 6 + corner * 2 + 1] = source.uvs[sourceUvOffset + 1];
    }

    const normalA = smoothNormalAt(a, sourceFace, faceData, incidence);
    const normalB = smoothNormalAt(b, sourceFace, faceData, incidence);
    const normalC = smoothNormalAt(c, sourceFace, faceData, incidence);
    const outIdsArray = [oa, ob, oc];
    const outIdsWorld = [a, b, c];
    const normals = [normalA, normalB, normalC];
    for (let corner = 0; corner < 3; corner += 1) {
      const outVertex = outIdsArray[corner];
      const weldedVertex = outIdsWorld[corner];
      const normal = normals[corner];
      const normalKey = `${Math.round(normal[0] * 1024)},${Math.round(normal[1] * 1024)},${Math.round(
        normal[2] * 1024,
      )}`;
      const cacheKey = `${outVertex}|${normalKey}`;
      let finalIndex = vertexCache.get(cacheKey);
      if (finalIndex === undefined) {
        finalIndex = outputPositions.length / 3;
        vertexCache.set(cacheKey, finalIndex);
        outputPositions.push(
          welded.positions[weldedVertex * 3],
          welded.positions[weldedVertex * 3 + 1],
          welded.positions[weldedVertex * 3 + 2],
        );
        outputUvs.push(uv[outVertex * 2], uv[outVertex * 2 + 1]);
        outputNormals.push(normal[0], normal[1], normal[2]);
      }
      outputIndices.push(finalIndex);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(outputPositions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(outputNormals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(outputUvs, 2));
  geometry.setIndex(
    new THREE.BufferAttribute(
      outputIndices.length > 65535 ? new Uint32Array(outputIndices) : new Uint16Array(outputIndices),
      1,
    ),
  );
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.name = 'HangarPaintMesh';

  return {
    geometry,
    sourceFaceByOut,
    sourceMaterialByOut,
    alignedOldUvs,
    outputTriangles: outFaceCount,
    outputVertices: outputPositions.length / 3,
  };
}

/**
 * Reuse an existing, complete UV layout. This is the fast path for textured
 * single-material OBJ / GLTF assets: the original texture can be painted in
 * place instead of repacking the model.
 */
function canPreserveOriginalUvs(source) {
  if (!source.sourceHasAllUvs || source.materials.length !== 1) return false;
  const uvs = source.uvs;
  for (let i = 0; i < uvs.length; i += 1) {
    const value = uvs[i];
    if (!Number.isFinite(value) || value < -0.002 || value > 1.002) return false;
  }
  return true;
}

const MATERIAL_TILE_MIN_FACES = 120000;
const MATERIAL_TILE_MAX_MATERIALS = 64;

/**
 * Very large multi-material assets (aircraft / vehicle rips with dozens of
 * textures) are too expensive for xatlas charting. If every face already has
 * usable UVs, retain them and lay each material's UV space out inside one
 * shared texture. This imports the complete model quickly and keeps authored
 * material detail.
 */
function canUseMaterialTilePath(source) {
  if (!source.sourceHasAllUvs || source.materials.length < 2) return false;
  if (source.faceCount < MATERIAL_TILE_MIN_FACES) return false;
  const used = new Set();
  for (let face = 0; face < source.faceCount; face += 1) {
    used.add(source.materialIndices[face]);
    if (used.size > MATERIAL_TILE_MAX_MATERIALS) return false;
  }
  if (used.size < 2) return false;
  for (let i = 0; i < source.uvs.length; i += 1) {
    if (!Number.isFinite(source.uvs[i])) return false;
  }
  return true;
}

function packMaterialTilesShelf(items, textureSize, margin, gap) {
  let x = margin;
  let y = margin;
  let rowHeight = 0;
  for (const item of items) {
    const side = item.side;
    if (x + side + margin > textureSize) {
      x = margin;
      y += rowHeight + gap;
      rowHeight = 0;
    }
    if (y + side + margin > textureSize) return null;
    item.x = x;
    item.y = y;
    item.w = side;
    item.h = side;
    x += side + gap;
    rowHeight = Math.max(rowHeight, side);
  }
  return items;
}

function planMaterialTiles(source, textureSize) {
  const materialCount = source.materials.length;
  const faceCounts = new Uint32Array(materialCount);
  const bounds = Array.from({ length: materialCount }, () => ({
    minU: Infinity,
    maxU: -Infinity,
    minV: Infinity,
    maxV: -Infinity,
  }));

  for (let face = 0; face < source.faceCount; face += 1) {
    const matIndex = source.materialIndices[face];
    if (!Number.isInteger(matIndex) || matIndex < 0 || matIndex >= materialCount) {
      return null;
    }
    faceCounts[matIndex] += 1;
    const b = bounds[matIndex];
    for (let corner = 0; corner < 3; corner += 1) {
      const u = source.uvs[face * 6 + corner * 2];
      const v = source.uvs[face * 6 + corner * 2 + 1];
      if (u < b.minU) b.minU = u;
      if (u > b.maxU) b.maxU = u;
      if (v < b.minV) b.minV = v;
      if (v > b.maxV) b.maxV = v;
    }
  }

  const used = [];
  for (let i = 0; i < materialCount; i += 1) {
    if (faceCounts[i] === 0) continue;
    const b = bounds[i];
    const spanU = Math.max(1e-6, b.maxU - b.minU);
    const spanV = Math.max(1e-6, b.maxV - b.minV);
    used.push({
      index: i,
      material: source.materials[i],
      faces: faceCounts[i],
      minU: b.minU,
      minV: b.minV,
      spanU,
      spanV,
      side: 16,
    });
  }
  if (used.length < 2 || used.length > MATERIAL_TILE_MAX_MATERIALS) return null;

  const textured = used.filter((item) => item.material.map);
  const totalTextureWeight = textured.reduce((sum, item) => sum + Math.max(item.faces, 1), 0);
  const margin = 6;
  const gap = 6;
  let scale = textureSize - margin * 2;
  let packed = null;

  for (let attempt = 0; attempt < 64; attempt += 1) {
    for (const item of used) {
      if (!item.material.map || totalTextureWeight === 0) {
        item.side = 16;
      } else {
        const weight = Math.max(item.faces, 1) / totalTextureWeight;
        item.side = Math.max(48, Math.round(scale * Math.sqrt(weight)));
      }
      item.side = Math.min(item.side, textureSize - margin * 2);
    }
    const items = used
      .slice()
      .sort((a, b) => b.side - a.side)
      .map((item) => item);
    packed = packMaterialTilesShelf(items, textureSize, margin, gap);
    if (packed) break;
    scale *= 0.92;
  }
  if (!packed) return null;

  for (const item of used) {
    const inset = 1;
    const innerW = Math.max(1, item.w - inset * 2);
    const innerH = Math.max(1, item.h - inset * 2);
    item.uScale = (innerW / textureSize) / item.spanU;
    item.vScale = (innerH / textureSize) / item.spanV;
    item.uOffset =
      (item.x + inset) / textureSize - item.minU * item.uScale;
    item.vOffset =
      (item.y + inset) / textureSize - item.minV * item.vScale;
  }

  const byMaterial = new Array(materialCount).fill(null);
  let tileArea = 0;
  for (const item of used) {
    byMaterial[item.index] = item;
    tileArea += item.side * item.side;
  }
  return {
    used,
    byMaterial,
    tileArea,
    utilization: tileArea / (textureSize * textureSize),
    texturedCount: textured.length,
  };
}

function buildMaterialTileGeometry({ source, welded, faceData, incidence, plan, options = {} }) {
  const vertexCount = source.faceCount * 3;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const indices = new Uint32Array(vertexCount);
  const sourcePositions = source.positions;

  for (let face = 0; face < source.faceCount; face += 1) {
    const tile = plan.byMaterial[source.materialIndices[face]];
    if (!tile) throw new Error('材质分块：发现未分配材质的三角面');
    for (let corner = 0; corner < 3; corner += 1) {
      const outputVertex = face * 3 + corner;
      const normal = [
        faceData.normals[face * 3],
        faceData.normals[face * 3 + 1],
        faceData.normals[face * 3 + 2],
      ];
      const normalLength =
        Math.hypot(normal[0], normal[1], normal[2]) || 1;
      const u = source.uvs[face * 6 + corner * 2] * tile.uScale + tile.uOffset;
      const v = source.uvs[face * 6 + corner * 2 + 1] * tile.vScale + tile.vOffset;
      positions[outputVertex * 3] = sourcePositions[face * 9 + corner * 3];
      positions[outputVertex * 3 + 1] = sourcePositions[face * 9 + corner * 3 + 1];
      positions[outputVertex * 3 + 2] = sourcePositions[face * 9 + corner * 3 + 2];
      normals[outputVertex * 3] = normal[0] / normalLength;
      normals[outputVertex * 3 + 1] = normal[1] / normalLength;
      normals[outputVertex * 3 + 2] = normal[2] / normalLength;
      uvs[outputVertex * 2] = u;
      uvs[outputVertex * 2 + 1] = v;
      indices[outputVertex] = outputVertex;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.name = 'HangarPaintMesh';
  return {
    geometry,
    outputTriangles: source.faceCount,
    outputVertices: vertexCount,
  };
}

async function buildMaterialTileCoverageMask({ geometry, textureSize, options }) {
  const uvAttribute = geometry.getAttribute('uv');
  const indexAttribute = geometry.getIndex();
  const uv = uvAttribute?.array;
  const indices = indexAttribute?.array;
  if (!uv || !indices) return new Uint8Array(textureSize * textureSize);
  const mask = new Uint8Array(textureSize * textureSize);
  const total = indices.length / 3;
  for (let face = 0; face < total; face += 1) {
    const i0 = indices[face * 3] * 2;
    const i1 = indices[face * 3 + 1] * 2;
    const i2 = indices[face * 3 + 2] * 2;
    const u0 = uv[i0] * textureSize;
    const v0 = uv[i0 + 1] * textureSize;
    const u1 = uv[i1] * textureSize;
    const v1 = uv[i1 + 1] * textureSize;
    const u2 = uv[i2] * textureSize;
    const v2 = uv[i2 + 1] * textureSize;
    const minX = Math.max(0, Math.floor(Math.min(u0, u1, u2)) - 1);
    const minY = Math.max(0, Math.floor(Math.min(v0, v1, v2)) - 1);
    const maxX = Math.min(textureSize - 1, Math.ceil(Math.max(u0, u1, u2)) + 1);
    const maxY = Math.min(textureSize - 1, Math.ceil(Math.max(v0, v1, v2)) + 1);
    if (maxX < minX || maxY < minY) continue;
    const denominator = (v1 - v2) * (u0 - u2) + (u2 - u1) * (v0 - v2);
    if (Math.abs(denominator) < 1e-9) continue;
    for (let y = minY; y <= maxY; y += 1) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x += 1) {
        const px = x + 0.5;
        const wa = ((v1 - v2) * (px - u2) + (u2 - u1) * (py - v2)) / denominator;
        const wb = ((v2 - v0) * (px - u2) + (u0 - u2) * (py - v2)) / denominator;
        const wc = 1 - wa - wb;
        if (wa < -1e-7 || wb < -1e-7 || wc < -1e-7) continue;
        mask[y * textureSize + x] = 1;
      }
    }
    if (face > 0 && face % 6000 === 0) {
      report(
        options,
        58 + (face / total) * 16,
        '构建 UV 边界',
        `${Math.round((face / total) * 100)}% · ${face}/${total} 面`,
      );
      await wait(0);
    }
  }
  let coveredCount = 0;
  for (let i = 0; i < mask.length; i += 1) if (mask[i]) coveredCount += 1;
  return { mask, coveredCount };
}

async function buildMaterialTileBase({ plan, textureSize, options }) {
  const canvas = document.createElement('canvas');
  canvas.width = textureSize;
  canvas.height = textureSize;
  const ctx = canvas.getContext('2d');
  const imageData = ctx.createImageData(textureSize, textureSize);
  const data = imageData.data;
  let prepared = 0;

  for (const tile of plan.used) {
    const material = tile.material;
    const sampler = prepareSampler(material);
    const [materialR, materialG, materialB] = hexRgb(material.color);
    const opacity = material.opacity ?? 1;
    const x0 = tile.x;
    const y0 = tile.y;
    const width = tile.w;
    const height = tile.h;

    for (let y = 0; y < height; y += 1) {
      const nv = (y + 0.5) / height;
      const sourceV = tile.minV + nv * tile.spanV;
      const row = y0 + y;
      for (let x = 0; x < width; x += 1) {
        const pixel = row * textureSize + x0 + x;
        const offset = pixel * 4;
        if (!sampler) {
          data[offset] = materialR;
          data[offset + 1] = materialG;
          data[offset + 2] = materialB;
          data[offset + 3] = 255;
        } else {
          const nu = (x + 0.5) / width;
          const sourceU = tile.minU + nu * tile.spanU;
          const sample = sampleBilinear(sampler, sourceU, sourceV);
          if (!sample) {
            data[offset] = materialR * 0.72;
            data[offset + 1] = materialG * 0.72;
            data[offset + 2] = materialB * 0.72;
            data[offset + 3] = 255;
          } else {
            const alpha = Math.min(1, Math.max(0, (sample[3] / 255) * opacity));
            data[offset] = sample[0] * alpha + materialR * (1 - alpha);
            data[offset + 1] = sample[1] * alpha + materialG * (1 - alpha);
            data[offset + 2] = sample[2] * alpha + materialB * (1 - alpha);
            data[offset + 3] = 255;
          }
        }
      }
    }
    prepared += 1;
    if (prepared % 3 === 0) {
      report(
        options,
        76 + (prepared / Math.max(1, plan.used.length)) * 18,
        '烘焙材质图集',
        `${prepared}/${plan.used.length} 个材质· ${width}px 分区`,
      );
      await wait(0);
    }
    material.sampler = null;
  }

  ctx.putImageData(imageData, 0, 0);
  return { canvas, imageData };
}

function buildOriginalUvGeometry({ source, welded, faceData, incidence, options = {} }) {
  const weldIds = welded.faceVertices;
  const outputPositions = [];
  const outputUvs = [];
  const outputNormals = [];
  const outputIndices = [];
  const vertexCache = new Map();

  for (let face = 0; face < source.faceCount; face += 1) {
    for (let corner = 0; corner < 3; corner += 1) {
      const weldedVertex = weldIds[face * 3 + corner];
      const normal = options.skipSmoothNormals
        ? [
            faceData.normals[face * 3],
            faceData.normals[face * 3 + 1],
            faceData.normals[face * 3 + 2],
          ]
        : smoothNormalAt(weldedVertex, face, faceData, incidence);
      const uvOffset = face * 6 + corner * 2;
      const u = source.uvs[uvOffset];
      const v = source.uvs[uvOffset + 1];
      const uQ = Math.round(u * 100000);
      const vQ = Math.round(v * 100000);
      const nQ = `${Math.round(normal[0] * 1024)},${Math.round(normal[1] * 1024)},${Math.round(
        normal[2] * 1024,
      )}`;
      const key = `${weldedVertex}|${uQ}|${vQ}|${nQ}`;
      let finalIndex = vertexCache.get(key);
      if (finalIndex === undefined) {
        finalIndex = outputPositions.length / 3;
        vertexCache.set(key, finalIndex);
        outputPositions.push(
          welded.positions[weldedVertex * 3],
          welded.positions[weldedVertex * 3 + 1],
          welded.positions[weldedVertex * 3 + 2],
        );
        outputUvs.push(u, v);
        outputNormals.push(normal[0], normal[1], normal[2]);
      }
      outputIndices.push(finalIndex);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(outputPositions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(outputNormals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(outputUvs, 2));
  geometry.setIndex(
    new THREE.BufferAttribute(
      outputIndices.length > 65535 ? new Uint32Array(outputIndices) : new Uint16Array(outputIndices),
      1,
    ),
  );
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.name = 'HangarPaintMesh';
  return {
    geometry,
    outputTriangles: source.faceCount,
    outputVertices: outputPositions.length / 3,
  };
}

/**
 * Prepare a source texture map as raw pixel data for CPU baking.
 */
function prepareSampler(materialSource) {
  const map = materialSource?.map;
  if (!map) return null;
  try {
    const image = map.image;
    if (!image) {
      console.warn(`[HANGAR] 材质「${materialSource.name || '未命名'}」的贴图未能解码，将使用纯色。`);
      return null;
    }
    let data;
    let width = 0;
    let height = 0;
    let flipY = map.flipY !== false;

    const imageWidth = Number(image.width || image.naturalWidth || image.videoWidth) || 0;
    const imageHeight = Number(image.height || image.naturalHeight || image.videoHeight) || 0;
    if (!imageWidth || !imageHeight) {
      console.warn(`[HANGAR] 材质「${materialSource.name || '未命名'}」的贴图尺寸无效。`);
      return null;
    }

    const maxSide = 4096;
    const resizeRatio = Math.min(1, maxSide / Math.max(imageWidth, imageHeight));
    width = Math.max(1, Math.round(imageWidth * resizeRatio));
    height = Math.max(1, Math.round(imageHeight * resizeRatio));

    if (image.data && image.data.length >= imageWidth * imageHeight * 4) {
      if (width === imageWidth && height === imageHeight) {
        data =
          image.data instanceof Uint8ClampedArray
            ? image.data
            : new Uint8ClampedArray(image.data.buffer, image.data.byteOffset, image.data.byteLength);
      } else {
        return null;
      }
    } else {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image, 0, 0, width, height);
      data = ctx.getImageData(0, 0, width, height).data;
    }

    if (map.matrixAutoUpdate) map.updateMatrix();
    const matrix = map.matrix?.elements ? Array.from(map.matrix.elements) : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    return {
      data,
      width,
      height,
      flipY,
      matrix,
      wrapS: map.wrapS,
      wrapT: map.wrapT,
      opacity: materialSource.opacity ?? 1,
      color: materialSource.color || '#ffffff',
    };
  } catch (error) {
    console.warn('[HANGAR] Could not bake texture map:', error);
    return null;
  }
}

function hexRgb(hex) {
  let source = hex;
  if (hex && typeof hex === 'object' && typeof hex.getHexString === 'function') {
    source = `#${hex.getHexString()}`;
  }
  const clean = String(source || '#888888').replace('#', '');
  const value = Number.parseInt(
    clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean,
    16,
  );
  if (!Number.isFinite(value)) return [136, 136, 136];
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function wrapCoordinate(value, mode) {
  if (mode === THREE.RepeatWrapping) return value - Math.floor(value);
  if (mode === THREE.MirroredRepeatWrapping) {
    const t = Math.abs(value) % 2;
    return t > 1 ? 2 - t : t;
  }
  return Math.min(1, Math.max(0, value));
}

function sampleBilinear(sampler, u, v) {
  const m = sampler.matrix;
  let tu = m[0] * u + m[3] * v + m[6];
  let tv = m[1] * u + m[4] * v + m[7];
  if (!Number.isFinite(tu) || !Number.isFinite(tv)) return null;
  tu = wrapCoordinate(tu, sampler.wrapS);
  tv = wrapCoordinate(tv, sampler.wrapT);

  const x = tu * sampler.width - 0.5;
  const logicalY = sampler.flipY ? 1 - tv : tv;
  const y = logicalY * sampler.height - 0.5;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const x1 = x0 + 1;
  const y1 = y0 + 1;
  const clampX = (value) => Math.min(sampler.width - 1, Math.max(0, value));
  const clampY = (value) => Math.min(sampler.height - 1, Math.max(0, value));
  const ax0 = clampX(x0);
  const ax1 = clampX(x1);
  const ay0 = clampY(y0);
  const ay1 = clampY(y1);
  const data = sampler.data;
  const idx00 = (ay0 * sampler.width + ax0) * 4;
  const idx10 = (ay0 * sampler.width + ax1) * 4;
  const idx01 = (ay1 * sampler.width + ax0) * 4;
  const idx11 = (ay1 * sampler.width + ax1) * 4;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  return [
    data[idx00] * w00 + data[idx10] * w10 + data[idx01] * w01 + data[idx11] * w11,
    data[idx00 + 1] * w00 + data[idx10 + 1] * w10 + data[idx01 + 1] * w01 + data[idx11 + 1] * w11,
    data[idx00 + 2] * w00 + data[idx10 + 2] * w10 + data[idx01 + 2] * w01 + data[idx11 + 2] * w11,
    data[idx00 + 3] * w00 + data[idx10 + 3] * w10 + data[idx01 + 3] * w01 + data[idx11 + 3] * w11,
  ];
}

function setPixel(data, offset, r, g, b) {
  data[offset] = r;
  data[offset + 1] = g;
  data[offset + 2] = b;
  data[offset + 3] = 255;
}

async function bakeAtlas({ triangles, source, textureSize, options }) {
  const materials = source.materials;
  materials.forEach((material, index) => {
    material.sampler = prepareSampler(material);
    material.rgb = hexRgb(material.color);
    material.prepared = material.sampler
      ? {
          rgb: hexRgb(material.color),
          opacity: material.opacity ?? 1,
        }
      : null;
    report(
      options,
      68 + (index / Math.max(1, materials.length)) * 3,
      '烘焙源贴图',
      material.sampler ? `准备材质 ${index + 1}` : `材质 ${index + 1} 使用纯色`,
    );
  });

  const canvas = document.createElement('canvas');
  canvas.width = textureSize;
  canvas.height = textureSize;
  const ctx = canvas.getContext('2d');
  const imageData = ctx.createImageData(textureSize, textureSize);
  const data = imageData.data;
  const coverage = new Uint8Array(textureSize * textureSize);
  const outIndices = triangles.indices;
  const xrefs = triangles.xrefs;
  const alignedOldUvs = triangles.alignedOldUvs;
  const materialByOut = triangles.sourceMaterialByOut;
  const total = outIndices.length / 3;

  for (let face = 0; face < total; face += 1) {
    const mat = materials[materialByOut[face]] || null;
    const matRgb = mat?.rgb || [136, 136, 136];
    const sampler = mat?.sampler || null;
    const mapOpacity = sampler ? (sampler.opacity ?? 1) : 1;
    const materialR = matRgb[0];
    const materialG = matRgb[1];
    const materialB = matRgb[2];

    const u0 = triangles.uv[outIndices[face * 3] * 2] * textureSize;
    const v0 = triangles.uv[outIndices[face * 3] * 2 + 1] * textureSize;
    const u1 = triangles.uv[outIndices[face * 3 + 1] * 2] * textureSize;
    const v1 = triangles.uv[outIndices[face * 3 + 1] * 2 + 1] * textureSize;
    const u2 = triangles.uv[outIndices[face * 3 + 2] * 2] * textureSize;
    const v2 = triangles.uv[outIndices[face * 3 + 2] * 2 + 1] * textureSize;

    let minX = Math.max(0, Math.floor(Math.min(u0, u1, u2)) - 1);
    let minY = Math.max(0, Math.floor(Math.min(v0, v1, v2)) - 1);
    let maxX = Math.min(textureSize - 1, Math.ceil(Math.max(u0, u1, u2)) + 1);
    let maxY = Math.min(textureSize - 1, Math.ceil(Math.max(v0, v1, v2)) + 1);
    if (maxX < minX || maxY < minY) continue;

    const denominator = (v1 - v2) * (u0 - u2) + (u2 - u1) * (v0 - v2);
    if (Math.abs(denominator) < 1e-9) continue;

    const oldU0 = alignedOldUvs[face * 6];
    const oldV0 = alignedOldUvs[face * 6 + 1];
    const oldU1 = alignedOldUvs[face * 6 + 2];
    const oldV1 = alignedOldUvs[face * 6 + 3];
    const oldU2 = alignedOldUvs[face * 6 + 4];
    const oldV2 = alignedOldUvs[face * 6 + 5];

    for (let y = minY; y <= maxY; y += 1) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x += 1) {
        const px = x + 0.5;
        let wa = ((v1 - v2) * (px - u2) + (u2 - u1) * (py - v2)) / denominator;
        let wb = ((v2 - v0) * (px - u2) + (u0 - u2) * (py - v2)) / denominator;
        let wc = 1 - wa - wb;
        if (wa < -1e-7 || wb < -1e-7 || wc < -1e-7) continue;
        if (wa > 1 + 1e-7 || wb > 1 + 1e-7 || wc > 1 + 1e-7) continue;
        const pixel = y * textureSize + x;
        const offset = pixel * 4;
        if (sampler) {
          const oldU = oldU0 * wa + oldU1 * wb + oldU2 * wc;
          const oldV = oldV0 * wa + oldV1 * wb + oldV2 * wc;
          const sample = sampleBilinear(sampler, oldU, oldV);
          if (!sample) {
            setPixel(data, offset, materialR * 0.72, materialG * 0.72, materialB * 0.72);
          } else {
            const alpha = (sample[3] / 255) * mapOpacity;
            const factor = alpha;
            data[offset] =
              (sample[0] * (sampler.rgb?.[0] ?? 255) / 255) * factor + materialR * (1 - factor);
            data[offset + 1] =
              (sample[1] * (sampler.rgb?.[1] ?? 255) / 255) * factor + materialG * (1 - factor);
            data[offset + 2] =
              (sample[2] * (sampler.rgb?.[2] ?? 255) / 255) * factor + materialB * (1 - factor);
            data[offset + 3] = 255;
          }
        } else {
          setPixel(data, offset, materialR, materialG, materialB);
        }
        coverage[pixel] = 1;
      }
    }

    if (face % 2500 === 0 && face > 0) {
      const pct = 71 + (face / total) * 24;
      report(options, pct, '烘焙源贴图', `${Math.round((face / total) * 100)}% · ${face}/${total} 面`);
      await wait(0);
    }
  }

  let coveredCount = 0;
  for (let i = 0; i < coverage.length; i += 1) {
    if (coverage[i] > 0) coveredCount += 1;
  }

  // Bleed chart colours outward by a few pixels so linear filtering does not
  // reveal transparent gaps along UV island borders.
  const pixels32 = new Uint32Array(data.buffer);
  for (let pass = 0; pass < 4; pass += 1) {
    const threshold = pass + 1;
    for (let y = 1; y < textureSize - 1; y += 1) {
      const row = y * textureSize;
      for (let x = 1; x < textureSize - 1; x += 1) {
        const pixel = row + x;
        if (coverage[pixel] !== 0) continue;
        let sourcePixel = -1;
        const up = pixel - textureSize;
        const down = pixel + textureSize;
        if (coverage[up] > 0 && coverage[up] <= threshold) sourcePixel = up;
        else if (coverage[down] > 0 && coverage[down] <= threshold) sourcePixel = down;
        else if (coverage[pixel - 1] > 0 && coverage[pixel - 1] <= threshold) sourcePixel = pixel - 1;
        else if (coverage[pixel + 1] > 0 && coverage[pixel + 1] <= threshold) sourcePixel = pixel + 1;
        if (sourcePixel >= 0) {
          pixels32[pixel] = pixels32[sourcePixel];
          coverage[pixel] = pass + 2;
        }
      }
    }
  }

  ctx.putImageData(imageData, 0, 0);
  const mask = new Uint8Array(coverage.length);
  for (let i = 0; i < coverage.length; i += 1) mask[i] = coverage[i] > 0 ? 1 : 0;
  return { canvas, imageData, mask, coveredCount };
}

/**
 * Core pipeline shared by OBJ / GLTF / STL / ZIP imports.
 */
async function buildModelFromScene(scene, meta, options = {}) {
  const textureSize = options.textureSize || DEFAULT_TEXTURE_SIZE;
  report(options, 9, '合并网格', '读取顶点与材质信息…');
  let source = flattenScene(scene);
  const sourceSkinTextureName = largestMaterialTextureName(source);
  const vehicleKind = detectVehicleKind(source, meta);
  const bodyOnlyRequested = Boolean(options.bodyOnly);
  const fullVehicleKind = vehicleKind !== 'aircraft';
  const applyBodyOnly = bodyOnlyRequested && vehicleKind === 'aircraft';
  let bodyOnlyInfo = null;
  if (applyBodyOnly) {
    const extracted = extractBodyOnlySource(source);
    if (extracted) {
      source = extracted.source;
      bodyOnlyInfo = extracted.info;
      report(
        options,
        14,
        '机体贴图',
        `保留主材质，排除 ${bodyOnlyInfo.excludedFaces.toLocaleString()} 个座舱/内饰/武器面`,
      );
    } else {
      report(options, 14, '机体贴图', '未找到独立主材质，回退完整模型');
    }
  } else if (vehicleKind === 'tank') {
    report(
      options,
      14,
      '坦克/装甲车辆',
      '保留车体、炮塔、火炮、履带等全部部件',
    );
  } else if (vehicleKind === 'helicopter') {
    report(
      options,
      14,
      '直升机',
      '保留机身、旋翼、尾桨、武器等全部部件',
    );
  } else if (vehicleKind === 'ship') {
    report(
      options,
      14,
      '舰船',
      '保留船体、上层建筑、炮塔、甲板等全部部件',
    );
  }
  report(options, 17, '焊接拓扑', `${source.faceCount.toLocaleString()} 个三角面`);
  const welded = weldVertices(source.positions, source.faceCount);
  const faceData = computeFaceData(welded, source.faceCount);
  const incidence = buildIncidence(welded.faceVertices, welded.vertexCount, source.faceCount);
  const preserveUvs = !options.forceUnwrap && canPreserveOriginalUvs(source);
  const forceVehicleTiles =
    !options.forceUnwrap && source.materials.length > 0 && source.faceCount > 1000;
  const useMaterialTiles =
    !preserveUvs && (canUseMaterialTilePath(source) || forceVehicleTiles);
  let finals = null;
  let bakeTriangles = null;
  let baked = null;
  let uvMode = 'atlas';
  let charts = 0;
  let atlasInfo = null;
  let materialTiles = 0;
  let materialTilePlan = null;

  if (preserveUvs) {
    uvMode = 'original';
    report(options, 22, '原生 UV', '保留原始 UV 坐标与贴图，直接进入绘制…');
    await wait(0);
    report(options, 58, '生成网格', '重建三角面与柔和法线…');
    finals = buildOriginalUvGeometry({ source, welded, faceData, incidence, options });
    const sequential = new Uint32Array(source.faceCount * 3);
    for (let i = 0; i < sequential.length; i += 1) sequential[i] = i;
    bakeTriangles = {
      uv: source.uvs,
      indices: sequential,
      alignedOldUvs: source.uvs,
      sourceMaterialByOut: source.materialIndices,
    };
  } else if (useMaterialTiles) {
    report(
      options,
      22,
      '材质分块',
      `检测到超大多材质模型（${source.faceCount.toLocaleString()} 面），保留原始材质 UV…`,
    );
    await wait(0);
    try {
      const plan = planMaterialTiles(source, textureSize);
      if (plan) {
        uvMode = 'material-tiles';
        materialTiles = plan.used.length;
        materialTilePlan = plan;
        charts = 0;
        report(
          options,
          44,
          '生成网格',
          `分配 ${plan.used.length} 个材质分区，重建 ${source.faceCount.toLocaleString()} 面…`,
        );
        await wait(0);
        finals = buildMaterialTileGeometry({
          source,
          welded,
          faceData,
          incidence,
          plan,
          options,
        });
        report(options, 57, '构建 UV 边界', '为油漆桶生成材质分区内的三角面掩码…');
        const coverage = options.skipCoverageMask
          ? { mask: null, coveredCount: 0 }
          : await buildMaterialTileCoverageMask({
              geometry: finals.geometry,
              textureSize,
              options,
            });
        report(options, 76, '烘焙材质图集', '将各材质源贴图写入共享分区…');
        const base = await buildMaterialTileBase({ plan, textureSize, options });
        baked = {
          ...base,
          mask: coverage.mask,
          coveredCount: coverage.coveredCount,
        };
        atlasInfo = {
          packMode: 'material-tiles',
          atlasCount: 1,
          charts: 0,
          fallback: false,
          texelsPerUnit: 0,
          utilization: plan.utilization,
        };
      }
    } catch (error) {
      console.warn('[HANGAR] Material tile import failed, falling back to xatlas:', error);
      finals = null;
      baked = null;
      atlasInfo = null;
      uvMode = 'atlas';
      materialTiles = 0;
      materialTilePlan = null;
      charts = 0;
    }
  }

  if (!finals) {
    const faceLookup = buildFaceLookup(welded.faceVertices, source.faceCount);
    report(options, 19, '展开 UV', '启动 xatlas 自动分块…');
    const unwrap = await unwrapGeometryAsync({
      positions: welded.positions,
      indices: welded.faceVertices,
      textureSize,
      onProgress: ({ percent, stage, detail }) => {
        report(options, 20 + Math.min(1, percent / 100) * 34, '展开 UV', detail || stage);
      },
    });
    atlasInfo = unwrap;
    charts = unwrap.charts;
    report(options, 58, '生成网格', '重建三角面与法线…');
    finals = prepareFinalGeometry({
      unwrap,
      welded,
      faceData,
      incidence,
      faceLookup,
      source,
    });
    bakeTriangles = {
      uv: unwrap.uv,
      xrefs: unwrap.xrefs,
      indices: unwrap.indices,
      alignedOldUvs: finals.alignedOldUvs,
      sourceMaterialByOut: finals.sourceMaterialByOut,
    };
  }

  if (!baked) {
    report(options, 66, '生成画布', `准备 ${textureSize} × ${textureSize} 贴图…`);
    baked = await bakeAtlas({
      triangles: bakeTriangles,
      source,
      textureSize,
      options,
    });
  }

  const utilization = Math.max(
    0,
    Math.min(1, baked.coveredCount / (textureSize * textureSize)),
  );

  const faceParts = new Uint32Array(finals.outputTriangles);
  if (uvMode === 'original' || uvMode === 'material-tiles') {
    faceParts.set(source.partIndices.subarray(0, finals.outputTriangles));
  } else {
    for (let i = 0; i < finals.outputTriangles; i += 1) {
      const sourceFace = finals.sourceFaceByOut?.[i] ?? 0;
      faceParts[i] = source.partIndices[sourceFace] ?? 0;
    }
  }
  const finalPartCounts = new Uint32Array(source.parts.length);
  for (let i = 0; i < faceParts.length; i += 1) {
    if (faceParts[i] < finalPartCounts.length) finalPartCounts[faceParts[i]] += 1;
  }
  const parts = source.parts.map((part, index) => ({
    ...part,
    faceCount: finalPartCounts[index],
  }));

  const stats = {
    sourceTriangles: source.faceCount,
    sourceVertices: welded.vertexCount,
    finalVertices: finals.outputVertices,
    finalTriangles: finals.outputTriangles,
    charts,
    materials: source.materials.length,
    objects: source.meshCount,
    parts: parts.length,
    textureSize,
    utilization,
    sourceHasUv: source.sourceHasUv,
    uvMode,
    uvPackMode: atlasInfo?.packMode || null,
    uvFallback: Boolean(atlasInfo?.fallback),
    subAtlases: atlasInfo?.atlasCount || 1,
    materialTiles,
    tankTextures: materialTilePlan
      ? materialTilePlan.used.map((item) => {
          const image = item.material?.map?.image;
          const sourceWidth =
            Number(image?.naturalWidth || image?.width) || 2048;
          const sourceHeight =
            Number(image?.naturalHeight || image?.height) || 2048;
          return {
            materialName: item.material?.name || '',
            textureName: item.material?.diffuseName || '',
            sourceWidth,
            sourceHeight,
            x: item.x,
            y: item.y,
            w: item.w,
            h: item.h,
            minU: item.minU,
            minV: item.minV,
            spanU: item.spanU,
            spanV: item.spanV,
            color: item.material?.color?.getHexString?.() || '808080',
          };
        })
      : [],
    originalDimensions: source.originalDimensions,
    normalizedScale: source.normalizedScale,
    texelsPerUnit: atlasInfo?.texelsPerUnit || 0,
    bodyOnly: Boolean(bodyOnlyInfo),
    bodyOnlyRequested,
    bodyOnlyInfo,
    vehicleKind,
    primaryTextureName:
      bodyOnlyInfo?.primaryTextureName || sourceSkinTextureName || '',
  };

  report(options, 98, '完成', '构建图层与预览…');

  return {
    geometry: finals.geometry,
    parts,
    faceParts,
    baseCanvas: baked.canvas,
    chartMask: baked.mask,
    textureSize,
    stats,
    name: cleanDisplayName(meta.name) || '未命名模型',
    format: meta.format || 'MODEL',
    fileSize: meta.fileSize || 0,
    vehicleKind,
    bodyOnlyInfo,
    warnings: meta.warnings || [],
    sourceTransform: {
      ...source.normalization,
      originalDimensions: source.originalDimensions,
    },
  };
}

/**
 * Import STL / OBJ / GLTF / GLB files, unwrap UVs, bake source textures and
 * return a paint-ready model.
 */
export async function importModelFiles(files, options = {}) {
  if (!files?.length) throw new Error('没有选择文件');
  let loaded = null;
  try {
    loaded = await loadSceneFromFiles(files, options);
    const result = await buildModelFromScene(loaded.scene, loaded.sceneData, options);
    return result;
  } finally {
    if (loaded) {
      try {
        disposeScene(loaded.scene);
      } catch {
        /* ignore cleanup */
      }
      loaded.context.dispose();
    }
  }
}


