/**
 * Shared xatlas UV unwrapping routine used by the worker and the main-thread fallback.
 * Input positions are already welded vertex positions, indices reference those vertices.
 */

function surfaceArea(positions, indices) {
  let area = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i] * 3;
    const ib = indices[i + 1] * 3;
    const ic = indices[i + 2] * 3;
    const abx = positions[ib] - positions[ia];
    const aby = positions[ib + 1] - positions[ia + 1];
    const abz = positions[ib + 2] - positions[ia + 2];
    const acx = positions[ic] - positions[ia];
    const acy = positions[ic + 1] - positions[ia + 1];
    const acz = positions[ic + 2] - positions[ia + 2];
    const cx = aby * acz - abz * acy;
    const cy = abz * acx - abx * acz;
    const cz = abx * acy - aby * acx;
    area += Math.sqrt(cx * cx + cy * cy + cz * cz) * 0.5;
  }
  return area;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function packOptions({ resolution, texelsPerUnit, padding, maxChartSize = 0 }) {
  const options = {
    padding,
    bilinear: true,
    rotateChartsToAxis: true,
    rotateCharts: true,
    blockAlign: false,
    bruteForce: false,
    createImage: false,
  };
  if (resolution > 0) {
    options.resolution = resolution;
    if (maxChartSize > 0) options.maxChartSize = maxChartSize;
  }
  options.texelsPerUnit = texelsPerUnit;
  return options;
}

/**
 * Convert xatlas output to the normalized, square texture UV space used by the
 * paint pipeline. If a model is too complex for one atlas, several sub-atlases
 * are tiled into one texture instead of failing the import.
 */
function extractAtlasData(atlas, textureSize, mode = 'single') {
  const mesh = atlas.getMesh(0);
  const atlasCount = Math.max(1, atlas.atlasCount);
  const uv = new Float32Array(mesh.vertexCount * 2);
  const xrefs = new Uint32Array(mesh.vertexCount);
  const atlasWidth = Math.max(1, atlas.width);
  const atlasHeight = Math.max(1, atlas.height);
  const tiled = mode === 'tiled' || atlasCount > 1;
  const grid = tiled ? Math.ceil(Math.sqrt(atlasCount)) : 1;
  const gutter = grid > 1 ? 0.008 : 0;
  const tileSize = grid > 1 ? (1 - gutter * (grid + 1)) / grid : 1;

  for (let i = 0; i < mesh.vertexCount; i += 1) {
    const vertex = mesh.vertices[i];
    let u = vertex.uv[0] / atlasWidth;
    let v = vertex.uv[1] / atlasHeight;
    if (tiled) {
      const atlasIndex = clamp(vertex.atlasIndex ?? 0, 0, atlasCount - 1);
      const column = atlasIndex % grid;
      const row = Math.floor(atlasIndex / grid);
      u = gutter + column * (tileSize + gutter) + clamp(u, 0, 1) * tileSize;
      v = gutter + row * (tileSize + gutter) + clamp(v, 0, 1) * tileSize;
    }
    uv[i * 2] = u;
    uv[i * 2 + 1] = v;
    xrefs[i] = vertex.xref;
  }
  for (let i = 0; i < uv.length; i += 1) {
    uv[i] = clamp(uv[i], 0.0002, 0.9998);
  }

  let utilization = 0;
  for (let i = 0; i < atlasCount; i += 1) {
    try {
      utilization += atlas.getUtilization(i);
    } catch {
      /* a sub-atlas may not expose utilization */
    }
  }
  utilization = atlasCount ? utilization / atlasCount : 0;

  return {
    uv,
    xrefs,
    indices: new Uint32Array(mesh.indices),
    width: textureSize,
    height: textureSize,
    charts: mesh.chartCount,
    atlasCount,
    // Each sub-atlas is scaled into a tile; its own utilization ratio carries
    // over to that tile, so the average is the atlas-wide ratio.
    utilization,
    texelsPerUnit: atlas.texelsPerUnit,
    packMode: tiled ? 'tiled' : mode,
    packedWidth: atlasWidth,
    packedHeight: atlasHeight,
  };
}

/**
 * @param {any} xatlasModule Initialized xatlas module
 * @param {{positions:Float32Array,indices:Uint32Array|Uint16Array,textureSize?:number,onProgress?:Function,forceAutoPack?:boolean}} options
 */
export function unwrapGeometry(xatlasModule, options) {
  const {
    positions,
    indices,
    textureSize = 2048,
    onProgress = () => {},
    forceAutoPack = false,
  } = options;
  if (!positions || positions.length < 9) throw new Error('模型没有可用的三角面');
  if (!indices || indices.length < 3) throw new Error('模型索引为空');

  const atlas = xatlasModule.createAtlas();
  try {
    const addError = atlas.addMesh({
      positions,
      indices: indices instanceof Uint32Array ? indices : new Uint32Array(indices),
    });
    if (addError !== 0) {
      throw new Error(`xatlas 网格错误：${xatlasModule.addMeshErrorString(addError)}`);
    }

    atlas.setProgressCallback((category, progress) => {
      onProgress(0, xatlasModule.progressCategoryString(category), progress);
      return true;
    });

    // Compute charts only once. If a first packing attempt needs more than one
    // atlas, repacking at a lower texel density is cheap and avoids running the
    // expensive charting process again.
    const chartOptions = {
      maxIterations: 1,
      normalDeviationWeight: 2,
      normalSeamWeight: 4,
      textureSeamWeight: 0.5,
      straightnessWeight: 6,
      roundnessWeight: 0.01,
      maxCost: 1.1,
    };
    atlas.computeCharts(chartOptions);

    const area = Math.max(surfaceArea(positions, indices), 1e-8);
    let density = Math.sqrt((textureSize * textureSize * 0.38) / area);
    density = clamp(density, 0.5, textureSize * 1.8);
    const initialDensity = density;
    const padding = Math.max(6, Math.round(textureSize / 256));
    const maxChartSize = Math.max(64, textureSize - padding * 2 - 2);
    let best = null;
    let lastError = null;

    // Preferred path: pack once into a 2K atlas. If xatlas needs several
    // sub-atlases for a very dense model, tile them into the same texture
    // instead of running the expensive packer repeatedly (which made huge
    // models hit the import timeout).
    if (!forceAutoPack) {
      try {
        atlas.packCharts(
          packOptions({
            resolution: textureSize,
            texelsPerUnit: density,
            padding,
            maxChartSize,
          }),
        );
        if (atlas.width > 0 && atlas.height > 0 && atlas.atlasCount > 0) {
          best = extractAtlasData(
            atlas,
            textureSize,
            atlas.atlasCount > 1 ? 'tiled' : 'single',
          );
        }
      } catch (error) {
        lastError = error;
      }
    }

    // Fallback: let xatlas choose the atlas dimensions. This always produces a
    // valid layout for the complete model even when it cannot fit the fixed 2K
    // square at the preferred texel density.
    if (!best) {
      // If packing failed entirely, let xatlas choose the atlas dimensions.
      let fallbackDensity = Math.max(0.05, initialDensity);
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          atlas.packCharts(
            packOptions({
              resolution: 0,
              texelsPerUnit: fallbackDensity,
              padding,
            }),
          );
          if (atlas.width > 0 && atlas.height > 0 && atlas.atlasCount > 0) {
            best = extractAtlasData(
              atlas,
              textureSize,
              atlas.atlasCount > 1 ? 'tiled' : 'auto',
            );
            if (atlas.atlasCount > 1) {
              // Auto-size normally returns one atlas; if the model still needs
              // sub-atlases, extracting them tiles the whole model into one map.
              best.fallback = true;
            }
            break;
          }
        } catch (error) {
          lastError = error;
        }
        fallbackDensity *= 0.45;
      }
    }

    atlas.setProgressCallback(null);
    if (!best) {
      throw lastError || new Error('无法为这个模型生成完整 UV 图集，模型可能包含损坏的面片');
    }
    best.fallback = Boolean(best.fallback || best.packMode !== 'single');
    return best;
  } finally {
    try {
      atlas.destroy();
    } catch {
      /* ignore wasm cleanup errors */
    }
  }
}
