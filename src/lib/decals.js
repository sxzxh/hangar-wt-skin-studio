import * as THREE from 'three';

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const X_AXIS = new THREE.Vector3(1, 0, 0);

function sourcePixels(image) {
  const width = Math.max(1, image.naturalWidth || image.width || 1);
  const height = Math.max(1, image.naturalHeight || image.height || 1);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);
  return {
    data: ctx.getImageData(0, 0, width, height).data,
    width,
    height,
  };
}

function decalBasis(n, basisRight = null, basisUp = null) {
  const hasBasis =
    basisRight &&
    basisUp &&
    Number.isFinite(basisRight.x) &&
    Number.isFinite(basisRight.y) &&
    Number.isFinite(basisRight.z);
  if (hasBasis) {
    const tangent = new THREE.Vector3(
      basisRight.x,
      basisRight.y,
      basisRight.z,
    ).normalize();
    tangent.addScaledVector(n, -tangent.dot(n)).normalize();
    let bitangent = new THREE.Vector3().crossVectors(n, tangent).normalize();
    const wantedUp = new THREE.Vector3(basisUp.x, basisUp.y, basisUp.z);
    if (bitangent.dot(wantedUp) < 0) bitangent.negate();
    return { tangent, bitangent };
  }
  const upRef = Math.abs(n.y) > 0.92 ? Z_AXIS : Y_AXIS;
  let tangent = new THREE.Vector3().crossVectors(upRef, n);
  if (tangent.lengthSq() < 1e-8) tangent = new THREE.Vector3().crossVectors(X_AXIS, n);
  tangent.normalize();
  const bitangent = new THREE.Vector3().crossVectors(n, tangent).normalize();
  return { tangent, bitangent };
}

function sampleBilinear(source, u, v) {
  const x = u * source.width - 0.5;
  const y = v * source.height - 0.5;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const cx0 = Math.min(source.width - 1, Math.max(0, x0));
  const cx1 = Math.min(source.width - 1, Math.max(0, x0 + 1));
  const cy0 = Math.min(source.height - 1, Math.max(0, y0));
  const cy1 = Math.min(source.height - 1, Math.max(0, y0 + 1));
  const data = source.data;
  const w = source.width;
  const i00 = (cy0 * w + cx0) * 4;
  const i10 = (cy0 * w + cx1) * 4;
  const i01 = (cy1 * w + cx0) * 4;
  const i11 = (cy1 * w + cx1) * 4;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  return [
    data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11,
    data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11,
    data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11,
    data[i00 + 3] * w00 + data[i10 + 3] * w10 + data[i01 + 3] * w01 + data[i11 + 3] * w11,
  ];
}

/**
 * Place an image in the surface tangent frame around the hit point.
 *
 * This is the non-projected decal path: per-face tangent-plane coordinates are
 * rasterized directly into the destination texture UVs. It keeps the image
 * shape on each panel and avoids step/edge wrapping. Source pixels are sampled
 * at their native resolution, so a 4K decal is not downsampled before it
 * reaches the 4K layer.
 */
export async function renderDecalCanvas({
  geometry,
  image,
  anchor,
  normal,
  width,
  height = null,
  rotation = 0,
  flipX = false,
  flipY = false,
  basisRight = null,
  basisUp = null,
  textureSize = 4096,
  faceParts = null,
  partId = null,
  faceAllowed = null,
  onProgress,
}) {
  if (!geometry || !image) throw new Error('缺少模型或贴画图片');
  const position = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  const index = geometry.getIndex();
  if (!position || !uv) throw new Error('模型缺少位置或 UV 数据，无法放置贴画');

  const source = sourcePixels(image);
  const aspect = source.height / Math.max(1, source.width);
  const worldWidth = Math.max(0.0001, width);
  const worldHeight = Math.max(0.0001, height || worldWidth * aspect);

  const n = new THREE.Vector3(normal.x, normal.y, normal.z);
  if (n.lengthSq() < 1e-8) n.set(0, 1, 0);
  n.normalize();
  const { tangent, bitangent } = decalBasis(n, basisRight, basisUp);
  const radians = (rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const right = tangent.clone().multiplyScalar(cos).addScaledVector(bitangent, sin).normalize();
  const up = bitangent.clone().multiplyScalar(cos).addScaledVector(tangent, -sin).normalize();

  const positionArray = position.array;
  const uvArray = uv.array;
  const indexArray = index?.array || null;
  const positionStride = position.itemSize || 3;
  const uvStride = uv.itemSize || 2;
  const triangleCount = indexArray ? indexArray.length / 3 : position.count / 3;
  const reach = Math.max(worldWidth, worldHeight) * 1.2;
  const depthLimit = Math.max(worldWidth, worldHeight) * 1.8;

  const canvas = document.createElement('canvas');
  canvas.width = textureSize;
  canvas.height = textureSize;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const imageData = ctx.createImageData(textureSize, textureSize);
  const target = imageData.data;
  const covered = new Uint8Array(textureSize * textureSize);
  let written = 0;
  let bboxMinX = textureSize;
  let bboxMinY = textureSize;
  let bboxMaxX = -1;
  let bboxMaxY = -1;

  for (let face = 0; face < triangleCount; face += 1) {
    if (faceAllowed && !faceAllowed(face)) {
      if (face % 6000 === 0) onProgress?.(face / triangleCount);
      continue;
    }
    if (!faceAllowed && faceParts && partId != null && faceParts[face] !== partId) {
      if (face % 6000 === 0) onProgress?.(face / triangleCount);
      continue;
    }

    const ia = indexArray ? indexArray[face * 3] : face * 3;
    const ib = indexArray ? indexArray[face * 3 + 1] : face * 3 + 1;
    const ic = indexArray ? indexArray[face * 3 + 2] : face * 3 + 2;
    const pa = ia * positionStride;
    const pb = ib * positionStride;
    const pc = ic * positionStride;
    const ax = positionArray[pa];
    const ay = positionArray[pa + 1];
    const az = positionArray[pa + 2];
    const bx = positionArray[pb];
    const by = positionArray[pb + 1];
    const bz = positionArray[pb + 2];
    const cx = positionArray[pc];
    const cy = positionArray[pc + 1];
    const cz = positionArray[pc + 2];

    const centerX = (ax + bx + cx) / 3 - anchor.x;
    const centerY = (ay + by + cy) / 3 - anchor.y;
    const centerZ = (az + bz + cz) / 3 - anchor.z;
    if (centerX * centerX + centerY * centerY + centerZ * centerZ > reach * reach) {
      if (face % 6000 === 0) onProgress?.(face / triangleCount);
      continue;
    }

    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const normalLength = Math.hypot(nx, ny, nz);
    if (normalLength < 1e-9) continue;
    // Export bakes only the exact faces used by the decal object, so we do not
    // need a normal-facing cull here. Keeping steep faces avoids gaps where a
    // decal wraps over a rounded turret edge.

    const daX = ax - anchor.x;
    const daY = ay - anchor.y;
    const daZ = az - anchor.z;
    const dbX = bx - anchor.x;
    const dbY = by - anchor.y;
    const dbZ = bz - anchor.z;
    const dcX = cx - anchor.x;
    const dcY = cy - anchor.y;
    const dcZ = cz - anchor.z;

    const raX = daX * right.x + daY * right.y + daZ * right.z;
    const raY = daX * up.x + daY * up.y + daZ * up.z;
    const raZ = daX * n.x + daY * n.y + daZ * n.z;
    const rbX = dbX * right.x + dbY * right.y + dbZ * right.z;
    const rbY = dbX * up.x + dbY * up.y + dbZ * up.z;
    const rbZ = dbX * n.x + dbY * n.y + dbZ * n.z;
    const rcX = dcX * right.x + dcY * right.y + dcZ * right.z;
    const rcY = dcX * up.x + dcY * up.y + dcZ * up.z;
    const rcZ = dcX * n.x + dcY * n.y + dcZ * n.z;

    if (
      (raZ < -depthLimit && rbZ < -depthLimit && rcZ < -depthLimit) ||
      (raZ > depthLimit && rbZ > depthLimit && rcZ > depthLimit)
    ) {
      continue;
    }

    const imageAX = raX / worldWidth + 0.5;
    const imageAY = 0.5 - raY / worldHeight;
    const imageBX = rbX / worldWidth + 0.5;
    const imageBY = 0.5 - rbY / worldHeight;
    const imageCX = rcX / worldWidth + 0.5;
    const imageCY = 0.5 - rcY / worldHeight;
    const minImageX = Math.min(imageAX, imageBX, imageCX);
    const maxImageX = Math.max(imageAX, imageBX, imageCX);
    const minImageY = Math.min(imageAY, imageBY, imageCY);
    const maxImageY = Math.max(imageAY, imageBY, imageCY);
    if (minImageX > 1 || maxImageX < 0 || minImageY > 1 || maxImageY < 0) continue;

    const u0 = uvArray[ia * uvStride];
    const v0 = uvArray[ia * uvStride + 1];
    const u1 = uvArray[ib * uvStride];
    const v1 = uvArray[ib * uvStride + 1];
    const u2 = uvArray[ic * uvStride];
    const v2 = uvArray[ic * uvStride + 1];
    if (
      u0 < 0 || u0 > 1 || v0 < 0 || v0 > 1 ||
      u1 < 0 || u1 > 1 || v1 < 0 || v1 > 1 ||
      u2 < 0 || u2 > 1 || v2 < 0 || v2 > 1
    ) {
      continue;
    }

    const minX = Math.max(0, Math.floor(Math.min(u0, u1, u2) * textureSize) - 1);
    const maxX = Math.min(textureSize - 1, Math.ceil(Math.max(u0, u1, u2) * textureSize) + 1);
    const minY = Math.max(0, Math.floor(Math.min(v0, v1, v2) * textureSize) - 1);
    const maxY = Math.min(textureSize - 1, Math.ceil(Math.max(v0, v1, v2) * textureSize) + 1);
    if (maxX < minX || maxY < minY) continue;

    const denominator = (v1 - v2) * (u0 - u2) + (u2 - u1) * (v0 - v2);
    if (Math.abs(denominator) < 1e-12) continue;

    for (let y = minY; y <= maxY; y += 1) {
      const py = (y + 0.5) / textureSize;
      for (let x = minX; x <= maxX; x += 1) {
        const pixel = y * textureSize + x;
        if (covered[pixel]) continue;
        const px = (x + 0.5) / textureSize;
        const wa =
          ((v1 - v2) * (px - u2) + (u2 - u1) * (py - v2)) / denominator;
        const wb =
          ((v2 - v0) * (px - u2) + (u0 - u2) * (py - v2)) / denominator;
        const wc = 1 - wa - wb;
        if (wa < -1e-6 || wb < -1e-6 || wc < -1e-6) continue;

        const imageU = wa * imageAX + wb * imageBX + wc * imageCX;
        const imageV = wa * imageAY + wb * imageBY + wc * imageCY;
        if (imageU < 0 || imageU > 1 || imageV < 0 || imageV > 1) continue;
        const sample = sampleBilinear(
          source,
          flipX ? 1 - imageU : imageU,
          flipY ? 1 - imageV : imageV,
        );
        if (sample[3] < 2) continue;

        const offset = pixel * 4;
        target[offset] = sample[0];
        target[offset + 1] = sample[1];
        target[offset + 2] = sample[2];
        target[offset + 3] = sample[3];
        covered[pixel] = 1;
        if (bboxMinX > x) bboxMinX = x;
        if (bboxMinY > y) bboxMinY = y;
        if (bboxMaxX < x) bboxMaxX = x;
        if (bboxMaxY < y) bboxMaxY = y;
        written += 1;
      }
    }

    if (face % 4000 === 0) {
      onProgress?.(face / triangleCount);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  ctx.putImageData(imageData, 0, 0);
  onProgress?.(1);
  return {
    canvas,
    written,
    bbox: written
      ? { x0: bboxMinX, y0: bboxMinY, x1: bboxMaxX, y1: bboxMaxY }
      : null,
    worldWidth,
    worldHeight,
    anchor: { x: anchor.x, y: anchor.y, z: anchor.z },
    normal: { x: n.x, y: n.y, z: n.z },
    right: { x: right.x, y: right.y, z: right.z },
    up: { x: up.x, y: up.y, z: up.z },
    rotation,
    flipX,
    flipY,
  };
}

function clipDecalPolygon(points, axis, boundary, keepGreater) {
  if (!points.length) return points;
  const epsilon = 1e-9;
  const inside = (point) =>
    keepGreater ? point[axis] >= boundary - epsilon : point[axis] <= boundary + epsilon;
  const output = [];
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const aInside = inside(a);
    const bInside = inside(b);
    if (aInside) output.push(a);
    if (aInside !== bInside) {
      const denominator = b[axis] - a[axis];
      if (Math.abs(denominator) < 1e-12) continue;
      const t = (boundary - a[axis]) / denominator;
      output.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        z: a.z + (b.z - a.z) * t,
        wx: a.wx + (b.wx - a.wx) * t,
        wy: a.wy + (b.wy - a.wy) * t,
        wz: a.wz + (b.wz - a.wz) * t,
      });
    }
  }
  return output;
}

/**
 * Build a regular decal patch by casting a grid of rays along the decal normal
 * onto the visible surface. This produces a continuous, seam-free patch even
 * on rounded turrets, and keeps a fixed grid resolution independent of the
 * decal's world size. The source texture remains untouched.
 */
export function buildDecalGrid({
  anchor,
  normal,
  width,
  height,
  rotation = 0,
  flipX = false,
  flipY = false,
  basisRight = null,
  basisUp = null,
  resolution = 64,
  faceFilter = null,
  raycast,
}) {
  if (!raycast) throw new Error('缺少贴花表面投射函数');
  const worldWidth = Math.max(0.0001, width);
  const worldHeight = Math.max(0.0001, height || width);
  const halfWidth = worldWidth * 0.5;
  const halfHeight = worldHeight * 0.5;

  const n = new THREE.Vector3(normal.x, normal.y, normal.z);
  if (n.lengthSq() < 1e-8) n.set(0, 1, 0);
  n.normalize();
  const { tangent, bitangent } = decalBasis(n, basisRight, basisUp);
  const radians = (rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const right = tangent.clone().multiplyScalar(cos).addScaledVector(bitangent, sin).normalize();
  const up = bitangent.clone().multiplyScalar(cos).addScaledVector(tangent, -sin).normalize();

  const columns = Math.max(8, Math.min(96, resolution));
  const rows = columns;
  const start = Math.max(worldWidth, worldHeight) * 1.2;
  const far = Math.max(worldWidth, worldHeight) * 3.2;
  const offset = Math.max(1e-4, Math.max(worldWidth, worldHeight) * 0.0025);
  const positions = [];
  const uvs = [];
  const normals = [];
  const valid = new Uint8Array((columns + 1) * (rows + 1));
  const faces = new Set();
  const direction = n.clone().negate();

  for (let iy = 0; iy <= rows; iy += 1) {
    const y = halfHeight - (iy / rows) * worldHeight;
    for (let ix = 0; ix <= columns; ix += 1) {
      const x = -halfWidth + (ix / columns) * worldWidth;
      const origin = new THREE.Vector3(
        anchor.x + right.x * x + up.x * y + n.x * start,
        anchor.y + right.y * x + up.y * y + n.y * start,
        anchor.z + right.z * x + up.z * y + n.z * start,
      );
      const hit = raycast(origin, direction, faceFilter, far);
      const index = iy * (columns + 1) + ix;
      if (!hit?.point || !hit?.faceNormal) continue;
      const nx = hit.faceNormal.x;
      const ny = hit.faceNormal.y;
      const nz = hit.faceNormal.z;
      const oriented = nx * n.x + ny * n.y + nz * n.z >= 0 ? 1 : -1;
      positions.push(
        hit.point.x + nx * oriented * offset,
        hit.point.y + ny * oriented * offset,
        hit.point.z + nz * oriented * offset,
      );
      normals.push(nx * oriented, ny * oriented, nz * oriented);
      let u = x / worldWidth + 0.5;
      let v = y / worldHeight + 0.5;
      if (flipX) u = 1 - u;
      if (flipY) v = 1 - v;
      uvs.push(u, v);
      valid[index] = 1;
      if (hit.faceIndex != null) faces.add(hit.faceIndex);
    }
  }

  if (positions.length < 3 * 3) return null;
  const indices = [];
  for (let iy = 0; iy < rows; iy += 1) {
    for (let ix = 0; ix < columns; ix += 1) {
      const a = iy * (columns + 1) + ix;
      const b = a + 1;
      const c = a + columns + 1;
      const d = c + 1;
      if (!valid[a] || !valid[b] || !valid[c] || !valid[d]) continue;
      // Each grid vertex is stored in scan order; because invalid vertices are
      // skipped, use a separate lookup table for triangle indices.
      indices.push(a, c, b, b, c, d);
    }
  }
  if (!indices.length) return null;

  // The vertex arrays above skipped invalid samples, so rebuild a compact
  // sequential index map and omit quads that reference missing vertices.
  const vertexMap = new Int32Array((columns + 1) * (rows + 1)).fill(-1);
  let write = 0;
  for (let i = 0; i < valid.length; i += 1) {
    if (!valid[i]) continue;
    vertexMap[i] = write;
    write += 1;
  }
  const compactIndices = [];
  for (let i = 0; i < indices.length; i += 3) {
    const ia = vertexMap[indices[i]];
    const ib = vertexMap[indices[i + 1]];
    const ic = vertexMap[indices[i + 2]];
    if (ia < 0 || ib < 0 || ic < 0) continue;
    compactIndices.push(ia, ib, ic);
  }
  if (!compactIndices.length) return null;

  // `positions` is already in insertion order of valid vertices; that order is
  // identical to the vertexMap order, so compact indices are valid.
  const output = new THREE.BufferGeometry();
  output.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  output.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  output.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  output.setIndex(compactIndices);
  output.computeBoundingSphere();
  output.computeBoundingBox();
  return {
    geometry: output,
    triangleCount: compactIndices.length / 3,
    faces,
    width: worldWidth,
    height: worldHeight,
    right: { x: right.x, y: right.y, z: right.z },
    up: { x: up.x, y: up.y, z: up.z },
    normal: { x: n.x, y: n.y, z: n.z },
  };
}

/**
 * Build a real surface decal mesh: model triangles are clipped against the
 * decal rectangle in tangent space. The texture is sampled directly by the
 * mesh with the source image's native UVs, so changing the decal's world size
 * rebuilds this geometry but never resamples the decal texture.
 */
export function buildDecalGeometry({
  geometry,
  anchor,
  normal,
  width,
  height = null,
  rotation = 0,
  flipX = false,
  flipY = false,
  faceParts = null,
  partId = null,
  faceAllowed = null,
}) {
  if (!geometry) throw new Error('缺少模型几何体');
  const position = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!position) throw new Error('模型缺少位置数据，无法建立贴花网格');

  const worldWidth = Math.max(0.0001, width);
  const worldHeight = Math.max(0.0001, height || width);
  const halfWidth = worldWidth * 0.5;
  const halfHeight = worldHeight * 0.5;

  const n = new THREE.Vector3(normal.x, normal.y, normal.z);
  if (n.lengthSq() < 1e-8) n.set(0, 1, 0);
  n.normalize();
  const upRef = Math.abs(n.y) > 0.92 ? Z_AXIS : Y_AXIS;
  let tangent = new THREE.Vector3().crossVectors(upRef, n);
  if (tangent.lengthSq() < 1e-8) tangent = new THREE.Vector3().crossVectors(X_AXIS, n);
  tangent.normalize();
  const bitangent = new THREE.Vector3().crossVectors(n, tangent).normalize();
  const radians = (rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const right = tangent.clone().multiplyScalar(cos).addScaledVector(bitangent, sin).normalize();
  const up = bitangent.clone().multiplyScalar(cos).addScaledVector(tangent, -sin).normalize();

  const positionArray = position.array;
  const indexArray = index?.array || null;
  const positionStride = position.itemSize || 3;
  const triangleCount = indexArray ? indexArray.length / 3 : position.count / 3;
  const offset = Math.max(1e-4, Math.max(worldWidth, worldHeight) * 0.005);
  const reach = Math.hypot(halfWidth, halfHeight) * 2.2;
  const vertices = [];
  const indices = [];
  const faces = new Set();

  for (let face = 0; face < triangleCount; face += 1) {
    if (faceAllowed && !faceAllowed(face)) continue;
    if (!faceAllowed && faceParts && partId != null && faceParts[face] !== partId) continue;

    const ia = indexArray ? indexArray[face * 3] : face * 3;
    const ib = indexArray ? indexArray[face * 3 + 1] : face * 3 + 1;
    const ic = indexArray ? indexArray[face * 3 + 2] : face * 3 + 2;
    const pa = ia * positionStride;
    const pb = ib * positionStride;
    const pc = ic * positionStride;
    const ax = positionArray[pa];
    const ay = positionArray[pa + 1];
    const az = positionArray[pa + 2];
    const bx = positionArray[pb];
    const by = positionArray[pb + 1];
    const bz = positionArray[pb + 2];
    const cx = positionArray[pc];
    const cy = positionArray[pc + 1];
    const cz = positionArray[pc + 2];

    const centerX = (ax + bx + cx) / 3 - anchor.x;
    const centerY = (ay + by + cy) / 3 - anchor.y;
    const centerZ = (az + bz + cz) / 3 - anchor.z;
    if (centerX * centerX + centerY * centerY + centerZ * centerZ > reach * reach) continue;

    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    const fnx = aby * acz - abz * acy;
    const fny = abz * acx - abx * acz;
    const fnz = abx * acy - aby * acx;
    const normalLength = Math.hypot(fnx, fny, fnz);
    if (normalLength < 1e-10) continue;
    let facing = (fnx * n.x + fny * n.y + fnz * n.z) / normalLength;
    // Some imported meshes have inconsistent triangle winding. Always offset
    // toward the decal normal so a reversed triangle is not pushed inside the
    // model and hidden by depth testing.
    let nx = fnx / normalLength;
    let ny = fny / normalLength;
    let nz = fnz / normalLength;
    if (facing < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
      facing = -facing;
    }
    if (!Number.isFinite(facing)) continue;

    const daX = ax - anchor.x;
    const daY = ay - anchor.y;
    const daZ = az - anchor.z;
    const dbX = bx - anchor.x;
    const dbY = by - anchor.y;
    const dbZ = bz - anchor.z;
    const dcX = cx - anchor.x;
    const dcY = cy - anchor.y;
    const dcZ = cz - anchor.z;

    const project = (dx, dy, dz, wx, wy, wz) => {
      const x = dx * right.x + dy * right.y + dz * right.z;
      const y = dx * up.x + dy * up.y + dz * up.z;
      const z = dx * n.x + dy * n.y + dz * n.z;
      return { x, y, z, wx, wy, wz };
    };

    let polygon = [
      project(daX, daY, daZ, ax, ay, az),
      project(dbX, dbY, dbZ, bx, by, bz),
      project(dcX, dcY, dcZ, cx, cy, cz),
    ];
    const minX = Math.min(polygon[0].x, polygon[1].x, polygon[2].x);
    const maxX = Math.max(polygon[0].x, polygon[1].x, polygon[2].x);
    const minY = Math.min(polygon[0].y, polygon[1].y, polygon[2].y);
    const maxY = Math.max(polygon[0].y, polygon[1].y, polygon[2].y);
    if (maxX < -halfWidth || minX > halfWidth || maxY < -halfHeight || minY > halfHeight) {
      continue;
    }

    polygon = clipDecalPolygon(polygon, 'x', -halfWidth, true);
    if (polygon.length < 3) continue;
    polygon = clipDecalPolygon(polygon, 'x', halfWidth, false);
    if (polygon.length < 3) continue;
    polygon = clipDecalPolygon(polygon, 'y', -halfHeight, true);
    if (polygon.length < 3) continue;
    polygon = clipDecalPolygon(polygon, 'y', halfHeight, false);
    if (polygon.length < 3) continue;

    const start = vertices.length / 6;
    for (const point of polygon) {
      let u = point.x / worldWidth + 0.5;
      let v = point.y / worldHeight + 0.5;
      if (flipX) u = 1 - u;
      if (flipY) v = 1 - v;
      vertices.push(
        point.wx + nx * offset,
        point.wy + ny * offset,
        point.wz + nz * offset,
        u,
        v,
        nx,
        ny,
        nz,
      );
    }
    for (let i = 1; i < polygon.length - 1; i += 1) {
      indices.push(start, start + i, start + i + 1);
    }
    faces.add(face);
  }

  if (!indices.length) return null;
  const output = new THREE.BufferGeometry();
  const vertexCount = vertices.length / 8;
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const normals = new Float32Array(vertexCount * 3);
  for (let i = 0; i < vertexCount; i += 1) {
    positions[i * 3] = vertices[i * 8];
    positions[i * 3 + 1] = vertices[i * 8 + 1];
    positions[i * 3 + 2] = vertices[i * 8 + 2];
    uvs[i * 2] = vertices[i * 8 + 3];
    uvs[i * 2 + 1] = vertices[i * 8 + 4];
    normals[i * 3] = vertices[i * 8 + 5];
    normals[i * 3 + 1] = vertices[i * 8 + 6];
    normals[i * 3 + 2] = vertices[i * 8 + 7];
  }
  output.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  output.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  output.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  output.setIndex(indices);
  output.computeBoundingSphere();
  output.computeBoundingBox();
  return {
    geometry: output,
    triangleCount: indices.length / 3,
    faces,
    width: worldWidth,
    height: worldHeight,
    right: { x: right.x, y: right.y, z: right.z },
    up: { x: up.x, y: up.y, z: up.z },
    normal: { x: n.x, y: n.y, z: n.z },
  };
}
