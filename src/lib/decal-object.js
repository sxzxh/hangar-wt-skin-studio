import * as THREE from 'three';
import { buildDecalGeometry, buildDecalGrid } from './decals.js';

let decalSerial = 0;

function normalizeNormal(normal) {
  const n = new THREE.Vector3(
    Number(normal?.x) || 0,
    Number(normal?.y) || 0,
    Number(normal?.z) || 0,
  );
  if (n.lengthSq() < 1e-10) n.set(0, 1, 0);
  return n.normalize();
}

function makeId() {
  decalSerial += 1;
  return `decal-${Date.now().toString(36)}-${decalSerial}`;
}

/**
 * A real decal object. Its texture is the untouched source image; changing
 * width/rotation only rebuilds the clipped surface mesh, so source pixels are
 * never resampled by the decal's on-model size.
 */
export class DecalObject {
  constructor({
    id = null,
    name = '贴花',
    assetId = null,
    image,
    imageSrc = '',
    anchor,
    normal,
    right = null,
    up = null,
    projection = 'surface',
    width,
    height = null,
    screenSize = 100,
    rotation = 0,
    flipX = false,
    flipY = false,
    opacity = 100,
    blend = 'source-over',
    partId = null,
    visible = true,
  }) {
    if (!image) throw new Error('贴花缺少图片');
    this.id = id || makeId();
    this.name = name;
    this.assetId = assetId;
    this.image = image;
    this.imageSrc = imageSrc || image.src || '';
    this.imageWidth = Math.max(1, image.naturalWidth || image.width || 1);
    this.imageHeight = Math.max(1, image.naturalHeight || image.height || 1);
    this.anchor = { x: anchor.x, y: anchor.y, z: anchor.z };
    this.normal = { x: normal.x, y: normal.y, z: normal.z };
    this.projection = projection === 'screen' ? 'screen' : 'surface';
    this.right = right ? { x: right.x, y: right.y, z: right.z } : null;
    this.up = up ? { x: up.x, y: up.y, z: up.z } : null;
    this.width = Math.max(0.0001, width);
    this.height = Math.max(0.0001, height || (this.width * this.imageHeight) / this.imageWidth);
    this.screenSize = Math.max(1, screenSize);
    this.rotation = rotation;
    this.flipX = Boolean(flipX);
    this.flipY = Boolean(flipY);
    this.opacity = Math.max(0, Math.min(100, opacity));
    this.blend = blend || 'source-over';
    this.partId = partId;
    this.visible = visible !== false;
    this.mesh = null;
    this.texture = null;
    this.material = null;
    this.faceFilter = null;
    this.faceIndices = null;
    this.modelGeometry = null;
    this.raycast = null;
    this._buildTexture();
    this._buildMaterial();
  }

  _buildTexture() {
    this.texture = new THREE.Texture(this.image);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.flipY = true;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = true;
    this.texture.anisotropy = 8;
    this.texture.needsUpdate = true;
    this.texture.name = `DecalTexture:${this.id}`;
  }

  _blendConfig() {
    if (this.blend === 'multiply') {
      return { blending: THREE.MultiplyBlending };
    }
    if (this.blend === 'screen') {
      return {
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcColorFactor,
        blendEquationAlpha: THREE.AddEquation,
        blendSrcAlpha: THREE.OneFactor,
        blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      };
    }
    return { blending: THREE.NormalBlending };
  }

  _buildMaterial() {
    const blend = this._blendConfig();
    this.material = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      opacity: this.opacity / 100,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      toneMapped: false,
      alphaTest: 0.004,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      ...blend,
    });
    this.material.name = `DecalMaterial:${this.id}`;
    if (this.mesh) this.mesh.material = this.material;
  }

  _updateMaterial() {
    if (!this.material) return;
    this.material.opacity = this.opacity / 100;
    const blend = this._blendConfig();
    this.material.blending = blend.blending;
    if (blend.blending === THREE.CustomBlending) {
      this.material.blendEquation = blend.blendEquation;
      this.material.blendSrc = blend.blendSrc;
      this.material.blendDst = blend.blendDst;
      this.material.blendEquationAlpha = blend.blendEquationAlpha;
      this.material.blendSrcAlpha = blend.blendSrcAlpha;
      this.material.blendDstAlpha = blend.blendDstAlpha;
    }
    this.material.needsUpdate = true;
  }

  attachToViewer(viewer) {
    if (!viewer?.decalGroup) throw new Error('视口缺少贴花对象分组');
    if (!this.mesh) {
      this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
      this.mesh.name = `HangarDecal:${this.id}`;
      this.mesh.renderOrder = 60;
      this.mesh.frustumCulled = false;
    }
    if (this.mesh.parent !== viewer.decalGroup) viewer.decalGroup.add(this.mesh);
    this.raycast = (origin, direction, faceFilter, far) =>
      viewer.raycastLocal(origin, direction, faceFilter, far);
    this.mesh.visible = this.visible;
    return this.mesh;
  }

  rebuild(modelGeometry, faceFilter = null) {
    this.modelGeometry = modelGeometry;
    this.faceFilter = faceFilter;
    const result = this.raycast
      ? buildDecalGrid({
          anchor: this.anchor,
          normal: this.normal,
          width: this.width,
          height: this.height,
          rotation: this.rotation,
          flipX: this.flipX,
          flipY: this.flipY,
          basisRight: this.projection === 'screen' ? this.right : null,
          basisUp: this.projection === 'screen' ? this.up : null,
          resolution: 48,
          faceFilter,
          raycast: this.raycast,
        })
      : buildDecalGeometry({
          geometry: modelGeometry,
          anchor: this.anchor,
          normal: this.normal,
          width: this.width,
          height: this.height,
          rotation: this.rotation,
          flipX: this.flipX,
          flipY: this.flipY,
          partId: this.partId,
          faceAllowed: faceFilter,
        });
    if (this.mesh?.geometry) this.mesh.geometry.dispose();
    if (!result || !this.mesh) {
      if (this.mesh) {
        this.mesh.geometry = new THREE.BufferGeometry();
        this.mesh.visible = false;
      }
      return 0;
    }
    this.mesh.geometry = result.geometry;
    this.faceIndices = result.faces;
    this.mesh.visible = this.visible;
    return result.triangleCount;
  }

  setSelected() {
    // Selection is represented by the UI list; no material tint is applied so
    // the decal still shows its real colors.
  }

  setVisible(visible) {
    this.visible = Boolean(visible);
    if (this.mesh) this.mesh.visible = this.visible;
  }

  refreshTexture() {
    if (!this.texture) return;
    this.texture.image = this.image;
    this.texture.needsUpdate = true;
  }

  setImage(image, imageSrc = '') {
    if (!image) return;
    const previous = this.texture;
    this.image = image;
    this.imageSrc = imageSrc || image.src || this.imageSrc;
    this.imageWidth = Math.max(1, image.naturalWidth || image.width || 1);
    this.imageHeight = Math.max(1, image.naturalHeight || image.height || 1);
    this._buildTexture();
    if (this.material) {
      this.material.map = this.texture;
      this.material.needsUpdate = true;
    }
    previous?.dispose?.();
  }

  setOpacity(value) {
    this.opacity = Math.max(0, Math.min(100, Number(value)));
    this._updateMaterial();
  }

  setBlend(value) {
    this.blend = value || 'source-over';
    this._updateMaterial();
  }

  setRotation(value) {
    this.rotation = Number(value) || 0;
  }

  setFlips(flipX, flipY) {
    this.flipX = Boolean(flipX);
    this.flipY = Boolean(flipY);
  }

  setSize(screenSize, width, height = null) {
    this.screenSize = Math.max(1, Number(screenSize) || 1);
    this.width = Math.max(0.0001, Number(width) || this.width);
    if (height) this.height = Math.max(0.0001, Number(height));
  }

  snapshot() {
    return {
      id: this.id,
      name: this.name,
      assetId: this.assetId,
      imageSrc: this.imageSrc,
      imageWidth: this.imageWidth,
      imageHeight: this.imageHeight,
      anchor: { ...this.anchor },
      normal: { ...this.normal },
      projection: this.projection,
      right: this.right ? { ...this.right } : null,
      up: this.up ? { ...this.up } : null,
      width: this.width,
      height: this.height,
      screenSize: this.screenSize,
      rotation: this.rotation,
      flipX: this.flipX,
      flipY: this.flipY,
      opacity: this.opacity,
      blend: this.blend,
      partId: this.partId,
      visible: this.visible,
    };
  }

  dispose() {
    if (this.mesh) {
      this.mesh.parent?.remove(this.mesh);
      this.mesh.geometry?.dispose?.();
      this.mesh = null;
    }
    this.material?.dispose?.();
    this.texture?.dispose?.();
    this.material = null;
    this.texture = null;
  }
}
