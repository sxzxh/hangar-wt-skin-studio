import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh';
import { clamp, lerp } from './ui.js';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

function makePadTexture() {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const center = size / 2;
  ctx.clearRect(0, 0, size, size);

  const glow = ctx.createRadialGradient(center, center, size * 0.04, center, center, size * 0.5);
  glow.addColorStop(0, 'rgba(127,139,120,.15)');
  glow.addColorStop(0.34, 'rgba(91,104,90,.09)');
  glow.addColorStop(0.7, 'rgba(30,36,33,.1)');
  glow.addColorStop(1, 'rgba(20,24,22,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, size, size);

  ctx.translate(center, center);
  const radii = [130, 235, 320, 390, 438];
  ctx.strokeStyle = 'rgba(201,209,195,.14)';
  ctx.lineWidth = 1.2;
  radii.forEach((radius, index) => {
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.strokeStyle = index === 3 ? 'rgba(224,169,78,.18)' : 'rgba(201,209,195,.11)';
    ctx.stroke();
  });

  // Dashed tracking ring.
  ctx.save();
  ctx.rotate(-0.18);
  ctx.strokeStyle = 'rgba(201,209,195,.22)';
  ctx.lineWidth = 2;
  ctx.setLineDash([16, 25]);
  ctx.beginPath();
  ctx.arc(0, 0, 356, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Crosshair and quarter ticks.
  ctx.strokeStyle = 'rgba(201,209,195,.11)';
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(-462, 0);
  ctx.lineTo(462, 0);
  ctx.moveTo(0, -462);
  ctx.lineTo(0, 462);
  ctx.stroke();

  for (let i = 0; i < 72; i += 1) {
    const angle = (i / 72) * Math.PI * 2;
    const long = i % 6 === 0;
    const inner = long ? 412 : 428;
    const outer = 448;
    ctx.beginPath();
    ctx.moveTo(Math.cos(angle) * inner, Math.sin(angle) * inner);
    ctx.lineTo(Math.cos(angle) * outer, Math.sin(angle) * outer);
    ctx.strokeStyle = long ? 'rgba(224,169,78,.3)' : 'rgba(201,209,195,.16)';
    ctx.lineWidth = long ? 2 : 1;
    ctx.stroke();
  }

  // Technical caption strips.
  ctx.fillStyle = 'rgba(199,208,196,.24)';
  ctx.font = '600 14px Rajdhani, monospace';
  ctx.textAlign = 'center';
  ctx.fillText('HANGAR  /  SURFACE TEST BAY 07', 0, 475);
  ctx.textAlign = 'left';
  ctx.font = '500 11px Rajdhani, monospace';
  ctx.fillText('X  0.00', -448, -412);
  ctx.fillText('Z  0.00', 376, 420);
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(224,169,78,.36)';
  ctx.fillText('PAINT READY', 448, -412);

  // Faded chevrons.
  ctx.strokeStyle = 'rgba(224,169,78,.08)';
  ctx.lineWidth = 22;
  for (const offset of [-1, 0, 1]) {
    ctx.beginPath();
    ctx.moveTo(-405, 120 + offset * 60);
    ctx.lineTo(-335, 170 + offset * 60);
    ctx.lineTo(-405, 220 + offset * 60);
    ctx.stroke();
  }
  return canvas;
}

function makeContactShadowTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 18, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(0,0,0,.5)');
  gradient.addColorStop(0.35, 'rgba(0,0,0,.28)');
  gradient.addColorStop(0.72, 'rgba(0,0,0,.08)');
  gradient.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  return canvas;
}

export class Viewer {
  constructor(container, canvas, options = {}) {
    this.container = container;
    this.canvas = canvas;
    this.options = options;
    this.model = null;
    this.texture = null;
    this.modelRoot = new THREE.Group();
    this.decalGroup = null;
    this.wireOverlay = null;
    this.partOverlay = null;
    this._activeFaceParts = null;
    this._activePartId = null;
    this.displayMesh = null;
    this.displayMaterial = null;
    this.displayGeometry = null;
    this.displayIndexArray = null;
    this.hiddenPartIds = null;
    this.autoRotate = false;
    this.isPainting = false;
    this.lastFrame = performance.now();
    this.cameraTween = null;
    this._disposed = false;
    this.ready = false;
    this.axisCanvas = options.axisCanvas || null;
    this.axisCtx = this.axisCanvas ? this.axisCanvas.getContext('2d') : null;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.25));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.78;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.domElement.style.touchAction = 'none';

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.01, 120);
    this.camera.position.set(3.8, 2.5, 4.6);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.rotateSpeed = 0.72;
    this.controls.zoomSpeed = 0.82;
    this.controls.panSpeed = 0.72;
    this.controls.screenSpacePanning = true;
    this.controls.zoomToCursor = true;
    this.controls.minPolarAngle = 0.04;
    // Allow a full vertical orbit, including the underside. The old 89° limit
    // made it impossible to inspect or paint the belly.
    this.controls.maxPolarAngle = Math.PI - 0.001;
    this.controls.target.set(0, 0.85, 0);
    this.controls.mouseButtons = {
      LEFT: null,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.ROTATE,
    };
    this.controls.touches = {
      ONE: null,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };
    this.controls.enabled = true;

    this.scene.add(this.modelRoot);
    this._setupEnvironment();
    this._setupLights();
    this._setupFloor();
    this._setupRaycaster();
    this.resize();
    this._observeResize();
    this._setupViewMode('paint');
    this.ready = true;
    this._animate = this._animate.bind(this);
    requestAnimationFrame(this._animate);
  }

  _setupEnvironment() {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    try {
      const environment = new RoomEnvironment();
      const envMap = pmrem.fromScene(environment, 0.035).texture;
      this.scene.environment = envMap;
      this.scene.environmentIntensity = 0.38;
      environment.traverse?.((child) => {
        child.geometry?.dispose?.();
        if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose?.());
        else child.material?.dispose?.();
      });
      this.environmentMap = envMap;
    } catch (error) {
      console.warn('[HANGAR] Environment setup failed:', error);
    } finally {
      pmrem.dispose();
    }
    this.ambient = new THREE.AmbientLight(0xa8b5b1, 0.1);
    this.scene.add(this.ambient);

    this.material = new THREE.MeshStandardMaterial({
      name: 'HangarPaintedSkin',
      color: 0xffffff,
      roughness: 0.8,
      metalness: 0.06,
      side: THREE.DoubleSide,
      envMapIntensity: 0.75,
      flatShading: false,
    });
  }

  _setupLights() {
    const hemi = new THREE.HemisphereLight(0xb7c8ca, 0x171912, 0.24);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffe3b7, 1.7);
    key.position.set(4.4, 7.2, 5.1);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 0.2;
    key.shadow.camera.far = 20;
    key.shadow.camera.left = -4.2;
    key.shadow.camera.right = 4.2;
    key.shadow.camera.top = 5;
    key.shadow.camera.bottom = -2.5;
    key.shadow.bias = -0.00012;
    key.shadow.normalBias = 0.018;
    key.shadow.radius = 2.4;
    this.scene.add(key);
    this.keyLight = key;

    const bellyFill = new THREE.DirectionalLight(0xc8d7d0, 1.35);
    bellyFill.position.set(-2.4, -5.5, 2.2);
    this.scene.add(bellyFill);
    this.bellyFill = bellyFill;

    const fill = new THREE.DirectionalLight(0x92adc1, 0.45);
    fill.position.set(-5.2, 3.3, 2.4);
    this.scene.add(fill);

    const rim = new THREE.DirectionalLight(0xffbb6f, 0.7);
    rim.position.set(-2.2, 2.3, -6.2);
    this.scene.add(rim);

    const coolRim = new THREE.PointLight(0x8db9c8, 5.5, 12, 1.8);
    coolRim.position.set(4.8, 2.2, -4.2);
    this.scene.add(coolRim);
  }

  _setupFloor() {
    this.floorGroup = new THREE.Group();
    this.floorEnabled = true;
    this.scene.add(this.floorGroup);

    const shadowCatcher = new THREE.Mesh(
      new THREE.PlaneGeometry(30, 30),
      new THREE.ShadowMaterial({ color: 0x000000, opacity: 0.32, transparent: true }),
    );
    shadowCatcher.rotation.x = -Math.PI / 2;
    shadowCatcher.position.y = 0.001;
    shadowCatcher.receiveShadow = true;
    shadowCatcher.renderOrder = 1;
    this.floorGroup.add(shadowCatcher);

    const padTexture = new THREE.CanvasTexture(makePadTexture());
    padTexture.colorSpace = THREE.SRGBColorSpace;
    padTexture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    const padMaterial = new THREE.MeshBasicMaterial({
      map: padTexture,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    });
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(5.3, 5.3), padMaterial);
    pad.rotation.x = -Math.PI / 2;
    pad.position.y = 0.006;
    pad.renderOrder = 2;
    this.floorGroup.add(pad);
    this.pad = pad;

    const contactTexture = new THREE.CanvasTexture(makeContactShadowTexture());
    contactTexture.colorSpace = THREE.SRGBColorSpace;
    const contact = new THREE.Mesh(
      new THREE.PlaneGeometry(3.4, 2.9),
      new THREE.MeshBasicMaterial({
        map: contactTexture,
        transparent: true,
        opacity: 0.75,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    contact.rotation.x = -Math.PI / 2;
    contact.position.y = 0.012;
    contact.renderOrder = 3;
    this.floorGroup.add(contact);
    this.contactShadow = contact;
  }

  _setupRaycaster() {
    this.raycaster = new THREE.Raycaster();
    this.raycaster.firstHitOnly = true;
    this.raycaster.params.Line.threshold = 0.01;
    this.decalRaycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
  }

  _observeResize() {
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);
    window.addEventListener('resize', () => this.resize());
  }

  _setupViewMode(mode) {
    this.viewMode = mode;
    if (mode === 'view') {
      this.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
      this.controls.touches.ONE = THREE.TOUCH.ROTATE;
    } else {
      this.controls.mouseButtons.LEFT = null;
      this.controls.touches.ONE = null;
    }
  }

  setViewMode(mode) {
    this._setupViewMode(mode === 'view' ? 'view' : 'paint');
  }

  /**
   * Install an imported and atlas-unwrapped model.
   */
  setModel(model) {
    if (!model?.geometry) throw new Error('没有可显示的模型几何体');
    this.disposePartOverlay();
    this.disposeDisplayMesh();
    this.disposeModelGeometry();
    this.model = model;
    const mesh = new THREE.Mesh(model.geometry, this.material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = 'PaintableModel';
    this.mesh = mesh;
    this.modelRoot.clear();
    this.modelRoot.add(mesh);
    this.partGroup = null;
    this.partMeshes = [];
    this._combinedCacheGeometry?.dispose?.();
    this._combinedCacheGeometry = null;
    this._combinedCacheKey = null;
    this._visibleVersion = (this._visibleVersion || 0) + 1;
    this.partMaterial = this.material;
    this.partBaseMaterial = this.partMaterial;
    this.partHighlightMaterial = new THREE.MeshBasicMaterial({
      color: 0xffb347,
      transparent: false,
      depthWrite: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    if (Array.isArray(model.partGeometries) && model.partGeometries.length) {
      this.partGroup = new THREE.Group();
      this.partGroup.name = 'HangarPartMeshes';
      for (const entry of model.partGeometries) {
        if (!entry?.positions?.length) continue;
        const partGeometry = new THREE.BufferGeometry();
        partGeometry.setAttribute(
          'position',
          new THREE.Float32BufferAttribute(entry.positions, 3),
        );
        partGeometry.setAttribute('uv', new THREE.Float32BufferAttribute(entry.uvs, 2));
        partGeometry.setIndex(entry.indices);
        partGeometry.computeVertexNormals();
        partGeometry.computeBoundingBox();
        partGeometry.computeBoundingSphere();
        const partMesh = new THREE.Mesh(partGeometry, this.partMaterial);
        partMesh.name = entry.name;
        partMesh.userData.partId = entry.partId;
        partMesh.castShadow = false;
        partMesh.receiveShadow = true;
        this.partMeshes.push(partMesh);
        this.partGroup.add(partMesh);
      }
      if (this.partMeshes.length) {
        this.modelRoot.add(this.partGroup);
        mesh.visible = false;
      }
    }
    this.decalGroup = new THREE.Group();
    this.decalGroup.name = 'HangarDecalObjects';
    this.modelRoot.add(this.decalGroup);
    this.baseOrientation = {
      positions: mesh.geometry.getAttribute('position')?.array?.slice() || null,
      normals: mesh.geometry.getAttribute('normal')?.array?.slice() || null,
    };
    if (!mesh.geometry.boundsTree) {
      mesh.geometry.computeBoundsTree({ targetLeafSize: 12 });
    }
    if (model.baseCanvas) this.attachTexture(model.baseCanvas);
    this.updateModelPlacement();
    this.frameModel(undefined, { animate: true });
    return mesh;
  }

  setModelTransform({ location, rotation, scale } = {}) {
    if (!this.modelRoot) return;
    if (location) {
      this.modelRoot.position.set(location[0] || 0, location[1] || 0, location[2] || 0);
    }
    if (rotation) {
      this.modelRoot.rotation.set(
        ((rotation[0] || 0) * Math.PI) / 180,
        ((rotation[1] || 0) * Math.PI) / 180,
        ((rotation[2] || 0) * Math.PI) / 180,
      );
    }
    if (scale) {
      this.modelRoot.scale.set(scale[0] || 1, scale[1] || 1, scale[2] || 1);
    }
    this.updateModelPlacement();
    this._updateBoundsHelper?.();
  }

  getModelTransform() {
    const root = this.modelRoot;
    if (!root) return null;
    return {
      location: root.position.toArray(),
      rotation: [
        (root.rotation.x * 180) / Math.PI,
        (root.rotation.y * 180) / Math.PI,
        (root.rotation.z * 180) / Math.PI,
      ],
      scale: root.scale.toArray(),
    };
  }

  setViewportOverlays({ grid, axes, bounds } = {}) {
    if (this.floorGroup && grid != null) this.floorGroup.visible = Boolean(grid);
    if (axes != null && this.scene) {
      if (!this.axesHelper) {
        this.axesHelper = new THREE.AxesHelper(1.4);
        this.axesHelper.renderOrder = 3;
        this.scene.add(this.axesHelper);
      }
      this.axesHelper.visible = Boolean(axes);
    }
    if (bounds != null && this.scene) {
      if (!this.boundsHelper) {
        this.boundsHelper = new THREE.Box3Helper(new THREE.Box3(), 0xe0a94e);
        this.boundsHelper.material.transparent = true;
        this.boundsHelper.material.opacity = 0.55;
        this.scene.add(this.boundsHelper);
      }
      this.boundsHelper.visible = Boolean(bounds);
      if (bounds) this._updateBoundsHelper();
    }
  }

  _updateBoundsHelper() {
    if (!this.boundsHelper || !this.modelRoot) return;
    this.boundsHelper.box.setFromObject(this.modelRoot);
    this.boundsHelper.updateMatrixWorld(true);
  }

  updateModelPlacement() {
    if (!this.mesh) return;
    this.mesh.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.modelRoot);
    const floorY = Math.min(0, box.min.y);
    this.floorGroup.position.y = floorY;
    this.pad.position.y = 0.006;
    const size = box.getSize(new THREE.Vector3());
    const scale = Math.max(0.4, Math.min(1.35, 2.4 / Math.max(size.x, size.z)));
    this.contactShadow.scale.set(scale, scale, 1);
    this.controls.minDistance = Math.max(0.45, Math.max(size.x, size.y, size.z) * 1.1);
    this.controls.maxDistance = Math.max(6, Math.max(size.x, size.y, size.z) * 12);
    this.controls.target.set(0, Math.max(0.2, size.y * 0.48), 0);
  }

  /** Approximate world-space width of a screen-pixel span at a surface point. */
  getWorldWidthForPixels(point, pixels) {
    if (!point || !this.camera) return 1;
    const distance = this.camera.position.distanceTo(point);
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const worldHeight = 2 * Math.max(0.001, distance) * Math.tan(fov / 2);
    const viewportHeight = this.renderer?.domElement?.clientHeight || 900;
    return Math.max(0.0001, (worldHeight * Number(pixels || 1)) / viewportHeight);
  }

  _disposePartOverlay() {
    if (this.partOutline) {
      if (this.partOutline.parent) this.partOutline.parent.remove(this.partOutline);
      this.partOutline.geometry?.dispose?.();
      this.partOutline.material?.dispose?.();
      this.partOutline = null;
    }
    if (!this.partOverlay) return;
    if (this.partOverlay.parent) this.partOverlay.parent.remove(this.partOverlay);
    this.partOverlay.geometry?.dispose?.();
    this.partOverlay.material?.dispose?.();
    this.partOverlay = null;
  }

  disposePartOverlay() {
    this._disposePartOverlay();
    this._activeFaceParts = null;
    this._activePartId = null;
  }

  clearPartHighlight() {
    if (this.partMeshes?.length) {
      for (const partMesh of this.partMeshes) partMesh.material = this.partMaterial;
    }
    if (this.partOverlay) this.partOverlay.visible = false;
    if (this.partOutline) this.partOutline.visible = false;
    this._activePartId = null;
    this._activePartIds = null;
  }

  setPartHighlights(faceParts, partIds) {
    const wanted =
      partIds instanceof Set
        ? partIds
        : new Set(Array.isArray(partIds) ? partIds : [partIds]);
    if (this.partMeshes?.length) {
      for (const partMesh of this.partMeshes) {
        partMesh.material = wanted.has(partMesh.userData.partId)
          ? this.partHighlightMaterial
          : this.partMaterial;
      }
      this._activePartIds = wanted;
      return wanted.size > 0;
    }
    if (!this.mesh || !faceParts || !wanted.size) {
      this.clearPartHighlight();
      return false;
    }
    const geometry = this.mesh.geometry;
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    const uv = geometry.getAttribute('uv');
    const index = geometry.getIndex();
    if (!position) return false;
    const triangleCount = index ? index.count / 3 : position.count / 3;

    this._activeFaceParts = faceParts;
    this._activePartIds = wanted;
    this._activePartId = wanted.size === 1 ? [...wanted][0] : null;
    this._disposePartOverlay();

    let selectedFaces = 0;
    for (let tri = 0; tri < triangleCount; tri += 1) {
      if (wanted.has(faceParts[tri])) selectedFaces += 1;
    }
    if (!selectedFaces) return false;

    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    const offset = Math.max(0.0002, (geometry.boundingSphere?.radius || 1) * 0.002);
    const vertexCount = selectedFaces * 6;
    const positions = new Float32Array(vertexCount * 3);
    const normals = normal ? new Float32Array(vertexCount * 3) : null;
    const uvs = uv ? new Float32Array(vertexCount * 2) : null;
    const indices = new Uint32Array(vertexCount);
    let out = 0;
    for (let tri = 0; tri < triangleCount; tri += 1) {
      if (!wanted.has(faceParts[tri])) continue;
      for (const side of [1, -1]) {
        for (let corner = 0; corner < 3; corner += 1) {
          const src = index ? index.getX(tri * 3 + corner) : tri * 3 + corner;
          const px = position.getX(src);
          const py = position.getY(src);
          const pz = position.getZ(src);
          let nx = 0;
          let ny = 0;
          let nz = 0;
          if (normal) {
            nx = normal.getX(src);
            ny = normal.getY(src);
            nz = normal.getZ(src);
            normals[out * 3] = nx;
            normals[out * 3 + 1] = ny;
            normals[out * 3 + 2] = nz;
          }
          positions[out * 3] = px + nx * offset * side;
          positions[out * 3 + 1] = py + ny * offset * side;
          positions[out * 3 + 2] = pz + nz * offset * side;
          if (uv) {
            uvs[out * 2] = uv.getX(src);
            uvs[out * 2 + 1] = uv.getY(src);
          }
          indices[out] = out;
          out += 1;
        }
      }
    }

    const overlayGeometry = new THREE.BufferGeometry();
    overlayGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    if (normals) overlayGeometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    if (uvs) overlayGeometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    overlayGeometry.setIndex(new THREE.BufferAttribute(indices, 1));
    overlayGeometry.computeBoundingSphere();
    const material = new THREE.MeshBasicMaterial({
      color: 0xe8b15a,
      transparent: true,
      opacity: 0.1,
      depthWrite: false,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const overlay = new THREE.Mesh(overlayGeometry, material);
    overlay.raycast = () => {};
    overlay.renderOrder = 6;
    overlay.frustumCulled = false;
    this.partOverlay = overlay;
    this.mesh.add(overlay);
    const edgeGeometry = new THREE.WireframeGeometry(overlayGeometry);
    const edgeMaterial = new THREE.LineBasicMaterial({
      color: 0xffc85a,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      depthTest: true,
      toneMapped: false,
    });
    const outline = new THREE.LineSegments(edgeGeometry, edgeMaterial);
    outline.raycast = () => {};
    outline.renderOrder = 7;
    outline.frustumCulled = false;
    this.partOutline = outline;
    this.mesh.add(outline);
    return true;
  }

  setPartHighlight(faceParts, partId) {
    return this.setPartHighlights(faceParts, partId == null ? [] : [partId]);
  }

  disposeDisplayMesh() {
    if (this.material) this.material.visible = true;
    if (!this.displayMesh) {
      this.displayMaterial = null;
      this.displayGeometry = null;
      this.displayIndexArray = null;
      return;
    }
    if (this.displayMesh.parent) this.displayMesh.parent.remove(this.displayMesh);
    this.displayMesh.geometry?.dispose?.();
    this.displayMesh.material?.dispose?.();
    this.displayMesh = null;
    this.displayGeometry = null;
    this.displayMaterial = null;
    this.displayIndexArray = null;
    this.hiddenPartIds = null;
  }

  _ensureDisplayMesh() {
    if (this.displayMesh) return;
    const geometry = this.mesh.geometry;
    const position = geometry.getAttribute('position');
    if (!position) return;
    const index = geometry.getIndex();
    const faceCount = index ? index.count / 3 : position.count / 3;
    const displayGeometry = new THREE.BufferGeometry();
    displayGeometry.setAttribute('position', position);
    const normal = geometry.getAttribute('normal');
    const uv = geometry.getAttribute('uv');
    if (normal) displayGeometry.setAttribute('normal', normal);
    if (uv) displayGeometry.setAttribute('uv', uv);
    this.displayIndexArray = new Uint32Array(Math.ceil(faceCount) * 3);
    displayGeometry.setIndex(new THREE.BufferAttribute(this.displayIndexArray, 1));
    displayGeometry.setDrawRange(0, 0);
    const material = this.material.clone();
    material.visible = true;
    material.map = this.material.map;
    material.needsUpdate = true;
    const mesh = new THREE.Mesh(displayGeometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.raycast = () => {};
    mesh.frustumCulled = false;
    this.mesh.add(mesh);
    this.displayGeometry = displayGeometry;
    this.displayMaterial = material;
    this.displayMesh = mesh;
  }

  _syncWireGeometry() {
    if (!this.wireOverlay || !this.mesh) return;
    this.wireOverlay.geometry =
      this.displayMesh?.visible && this.displayGeometry
        ? this.displayGeometry
        : this.mesh.geometry;
  }

  setPartVisibility(hiddenPartIds, faceParts) {
    if (!this.mesh) return;
    const hidden =
      hiddenPartIds instanceof Set ? hiddenPartIds : new Set(hiddenPartIds || []);
    if (this.partMeshes?.length) {
      let changed = false;
      for (const partMesh of this.partMeshes) {
        const visible = !hidden.has(partMesh.userData.partId);
        if (partMesh.visible !== visible) {
          partMesh.visible = visible;
          changed = true;
        }
      }
      if (changed) this._visibleVersion = (this._visibleVersion || 0) + 1;
      return;
    }
    this.hiddenPartIds = hidden;
    if (!hidden.size) {
      if (this.displayMesh) this.displayMesh.visible = false;
      this.material.visible = true;
      this._syncWireGeometry();
      return;
    }
    this._ensureDisplayMesh();
    if (!this.displayGeometry) return;
    const geometry = this.mesh.geometry;
    const index = geometry.getIndex();
    const position = geometry.getAttribute('position');
    const faceCount = index ? index.count / 3 : position.count / 3;
    const target = this.displayIndexArray;
    let used = 0;
    for (let face = 0; face < faceCount; face += 1) {
      const partId = faceParts?.[face];
      if (partId != null && hidden.has(partId)) continue;
      if (index) {
        target[used] = index.getX(face * 3);
        target[used + 1] = index.getX(face * 3 + 1);
        target[used + 2] = index.getX(face * 3 + 2);
      } else {
        target[used] = face * 3;
        target[used + 1] = face * 3 + 1;
        target[used + 2] = face * 3 + 2;
      }
      used += 3;
    }
    const displayIndex = this.displayGeometry.getIndex();
    if (displayIndex) displayIndex.needsUpdate = true;
    this.displayGeometry.setDrawRange(0, used);
    this.displayMesh.visible = used > 0;
    this.material.visible = false;
    this._syncWireGeometry();
  }

  getCameraState() {
    return {
      position: this.camera.position.toArray(),
      target: this.controls.target.toArray(),
    };
  }

  setCameraState(state) {
    if (!state?.position || !state?.target) return false;
    this.cameraTween = null;
    this.camera.position.fromArray(state.position);
    this.controls.target.fromArray(state.target);
    this.controls.update();
    return true;
  }

  addDecalMesh(mesh) {
    if (!this.decalGroup || !mesh) return;
    this.decalGroup.add(mesh);
  }

  removeDecalMesh(mesh) {
    if (!this.decalGroup || !mesh) return;
    if (mesh.parent === this.decalGroup) this.decalGroup.remove(mesh);
  }

  attachTexture(canvas) {
    if (this.texture && this.texture.image === canvas) {
      this.texture.needsUpdate = true;
      if (this.partMaterial) {
        this.partMaterial.map = this.texture;
        this.partMaterial.needsUpdate = true;
      }
      return this.texture;
    }
    if (this.texture) {
      this.texture.dispose();
      this.texture = null;
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.flipY = false;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    texture.needsUpdate = true;
    this.texture = texture;
    this.material.map = texture;
    this.material.needsUpdate = true;
    if (this.displayMaterial) {
      this.displayMaterial.map = texture;
      this.displayMaterial.needsUpdate = true;
    }
    if (this.partMaterial) {
      this.partMaterial.map = texture;
      this.partMaterial.needsUpdate = true;
    }

    return texture;
  }

  updateTexture() {
    if (this._textureUpdateQueued) return;
    this._textureUpdateQueued = true;
    requestAnimationFrame(() => {
      this._textureUpdateQueued = false;
      if (!this.texture) return;
      this.texture.needsUpdate = true;
      this.material.needsUpdate = true;
      if (this.displayMaterial) this.displayMaterial.needsUpdate = true;
    });
  }

  setRoughness(value) {
    this.material.roughness = clamp(value, 0, 1);
    this.material.needsUpdate = true;
    if (this.displayMaterial) {
      this.displayMaterial.roughness = this.material.roughness;
      this.displayMaterial.needsUpdate = true;
    }
  }

  setMetalness(value) {
    this.material.metalness = clamp(value, 0, 1);
    this.material.needsUpdate = true;
    if (this.displayMaterial) {
      this.displayMaterial.metalness = this.material.metalness;
      this.displayMaterial.needsUpdate = true;
    }
  }

  setFlatShading(value) {
    this.material.flatShading = Boolean(value);
    this.material.needsUpdate = true;
    if (this.displayMaterial) {
      this.displayMaterial.flatShading = this.material.flatShading;
      this.displayMaterial.needsUpdate = true;
    }
  }

  setWireframe(value) {
    this.wireframeEnabled = Boolean(value);
    if (!this.mesh) return;
    if (!this.wireOverlay) {
      this.wireOverlay = new THREE.Mesh(
        this.mesh.geometry,
        new THREE.MeshBasicMaterial({
          color: 0x1c211e,
          wireframe: true,
          transparent: true,
          opacity: 0.24,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        }),
      );
      this.wireOverlay.renderOrder = 4;
      this.wireOverlay.raycast = () => {};
      this.modelRoot.add(this.wireOverlay);
    }
    this._syncWireGeometry();
    this.wireOverlay.visible = this.wireframeEnabled;
  }

  setFloorVisible(value) {
    this.floorEnabled = Boolean(value);
    this._syncFloorVisibility();
  }

  _syncFloorVisibility() {
    if (!this.floorGroup) return;
    const belowFloor =
      this.camera &&
      this.camera.position.y < this.floorGroup.position.y + 0.01;
    this.floorGroup.visible = Boolean(this.floorEnabled) && !belowFloor;
  }

  setAutoRotate(value) {
    this.autoRotate = Boolean(value);
  }

  setPainting(value) {
    this.isPainting = Boolean(value);
  }

  rotateModel(axis = 'y', degrees = 90) {
    if (!this.mesh) return;
    const radians = THREE.MathUtils.degToRad(degrees);
    const matrix = new THREE.Matrix4();
    if (axis === 'x') matrix.makeRotationX(radians);
    else if (axis === 'y') matrix.makeRotationY(radians);
    else if (axis === 'z') matrix.makeRotationZ(radians);
    else matrix.identity();

    // Reset display rotation before baking orientation so exports are stable.
    this.mesh.rotation.set(0, 0, 0);
    this.mesh.geometry.applyMatrix4(matrix);
    this.mesh.geometry.computeBoundingBox();
    this.mesh.geometry.computeBoundingSphere();
    const box = this.mesh.geometry.boundingBox;
    const centerX = (box.min.x + box.max.x) / 2;
    const centerZ = (box.min.z + box.max.z) / 2;
    this.mesh.geometry.translate(-centerX, -box.min.y, -centerZ);
    this.mesh.geometry.computeBoundingBox();
    this.mesh.geometry.computeBoundingSphere();
    this.mesh.geometry.disposeBoundsTree?.();
    this.mesh.geometry.computeBoundsTree({ targetLeafSize: 12 });
    if (this.wireOverlay) this.wireOverlay.geometry = this.mesh.geometry;
    if (this._activePartIds?.size) {
      this.setPartHighlights(this._activeFaceParts, this._activePartIds);
    }
    this.onModelTransform?.({
      matrix,
      translation: new THREE.Vector3(-centerX, -box.min.y, -centerZ),
    });
    this.updateModelPlacement();
    this.frameModel(undefined, { animate: true });
  }

  resetOrientation() {
    if (!this.mesh || !this.baseOrientation) return;
    this.mesh.rotation.set(0, 0, 0);
    const geometry = this.mesh.geometry;
    if (this.baseOrientation.positions) {
      const attribute = geometry.getAttribute('position');
      attribute.array.set(this.baseOrientation.positions);
      attribute.needsUpdate = true;
    }
    if (this.baseOrientation.normals) {
      const attribute = geometry.getAttribute('normal');
      attribute.array.set(this.baseOrientation.normals);
      attribute.needsUpdate = true;
    }
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    geometry.disposeBoundsTree?.();
    geometry.computeBoundsTree({ targetLeafSize: 12 });
    if (this.wireOverlay) this.wireOverlay.geometry = geometry;
    if (this._activePartIds?.size) {
      this.setPartHighlights(this._activeFaceParts, this._activePartIds);
    }
    this.updateModelPlacement();
    this.frameModel(undefined, { animate: true });
  }

  getViewDirection(name) {
    switch (name) {
      case 'front':
        return new THREE.Vector3(0, 0.15, 1);
      case 'back':
        return new THREE.Vector3(0, 0.15, -1);
      case 'left':
        return new THREE.Vector3(-1, 0.1, 0);
      case 'right':
        return new THREE.Vector3(1, 0.1, 0);
      case 'top':
        return new THREE.Vector3(0.001, 1, 0.001);
      default:
        return new THREE.Vector3(1, 0.38, 1.12);
    }
  }

  frameModel(directionName, { animate = true } = {}) {
    if (!this.mesh) return;
    this.mesh.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.mesh);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const target = box.getCenter(new THREE.Vector3());
    const direction = this.getViewDirection(directionName).normalize();
    const forward = direction.clone().negate();
    const right = new THREE.Vector3().crossVectors(forward, this.camera.up);
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
    right.normalize();
    const up = new THREE.Vector3().crossVectors(right, forward).normalize();
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const tanY = Math.tan(fov / 2);
    const tanX = tanY * Math.max(0.35, this.camera.aspect);
    const margin = 0.9;
    let distance = 0;
    const relative = new THREE.Vector3();

    // Fit the real vertex silhouette rather than the AABB. Long, swept shapes
    // (aircraft, ships) would otherwise sit tiny in the middle of an oversized
    // empty bounding box.
    const positionAttribute = this.mesh.geometry?.getAttribute?.('position');
    if (positionAttribute?.array) {
      const array = positionAttribute.array;
      const stride = positionAttribute.itemSize || 3;
      for (let i = 0; i < positionAttribute.count; i += 1) {
        const offset = i * stride;
        relative.set(
          array[offset] - target.x,
          array[offset + 1] - target.y,
          array[offset + 2] - target.z,
        );
        const depth = relative.dot(direction);
        const horizontal = Math.abs(relative.dot(right));
        const vertical = Math.abs(relative.dot(up));
        distance = Math.max(
          distance,
          depth + horizontal / (tanX * margin),
          depth + vertical / (tanY * margin),
        );
      }
    } else {
      const corners = [
        new THREE.Vector3(box.min.x, box.min.y, box.min.z),
        new THREE.Vector3(box.min.x, box.min.y, box.max.z),
        new THREE.Vector3(box.min.x, box.max.y, box.min.z),
        new THREE.Vector3(box.min.x, box.max.y, box.max.z),
        new THREE.Vector3(box.max.x, box.min.y, box.min.z),
        new THREE.Vector3(box.max.x, box.min.y, box.max.z),
        new THREE.Vector3(box.max.x, box.max.y, box.min.z),
        new THREE.Vector3(box.max.x, box.max.y, box.max.z),
      ];
      for (const corner of corners) {
        relative.subVectors(corner, target);
        const depth = relative.dot(direction);
        const horizontal = Math.abs(relative.dot(right));
        const vertical = Math.abs(relative.dot(up));
        distance = Math.max(
          distance,
          depth + horizontal / (tanX * margin),
          depth + vertical / (tanY * margin),
        );
      }
    }
    distance = Math.max(this.controls.minDistance || 0.5, distance * 1.04);
    const position = target.clone().addScaledVector(direction, distance);

    this.controls.target.copy(target);
    if (!animate || this.options.reducedMotion) {
      this.camera.position.copy(position);
      this.controls.update();
      this.cameraTween = null;
    } else {
      this.cameraTween = {
        start: performance.now(),
        duration: 520,
        fromPosition: this.camera.position.clone(),
        toPosition: position.clone(),
        fromTarget: this.controls.target.clone(),
        toTarget: target.clone(),
      };
      this.controls.target.copy(target);
    }
    this.controls.minDistance = Math.max(0.4, sphere.radius * 0.5);
    this.controls.maxDistance = Math.max(8, sphere.radius * 12);
    this.controls.update();
  }

  resetCamera() {
    this.frameModel(undefined, { animate: true });
  }

  resize() {
    if (!this.container) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    if (this.axisCanvas) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.axisCanvas.width = Math.round(88 * dpr);
      this.axisCanvas.height = Math.round(88 * dpr);
    }
  }

  pointerToNDC(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const y = -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    return new THREE.Vector2(x, y);
  }

  raycastLocal(origin, direction, faceFilter = null, far = Infinity) {
    if (!this.mesh) return null;
    const rayOrigin = origin.clone().applyMatrix4(this.mesh.matrixWorld);
    const rayDirection = direction
      .clone()
      .transformDirection(this.mesh.matrixWorld)
      .normalize();
    const raycaster = this.decalRaycaster;
    raycaster.set(rayOrigin, rayDirection);
    raycaster.near = 0;
    raycaster.far = far;
    raycaster.firstHitOnly = true;
    let candidates = raycaster.intersectObject(this.mesh, false);
    let hit =
      candidates.find(
        (entry) =>
          entry.faceIndex != null &&
          (!faceFilter || faceFilter(entry.faceIndex)),
      ) || null;
    if (!hit && faceFilter) {
      raycaster.firstHitOnly = false;
      candidates = raycaster.intersectObject(this.mesh, false);
      hit =
        candidates.find(
          (entry) =>
            entry.faceIndex != null &&
            (!faceFilter || faceFilter(entry.faceIndex)),
        ) || null;
    }
    if (!hit) return null;
    const worldPoint = hit.point.clone();
    const localPoint = this.mesh.worldToLocal(worldPoint.clone());
    const faceNormal = hit.face?.normal?.clone?.() || new THREE.Vector3(0, 1, 0);
    return {
      ...hit,
      point: localPoint,
      faceNormal,
      distance: hit.distance,
      faceIndex: hit.faceIndex,
    };
  }

  raycastPartLocal(partId, origin, direction, faceFilter = null, far = Infinity) {
    const partMesh = this.partMeshes?.find(
      (mesh) => mesh.userData.partId === partId,
    );
    if (!partMesh || partMesh.visible === false) return null;
    const rayOrigin = origin.clone().applyMatrix4(partMesh.matrixWorld);
    const rayDirection = direction
      .clone()
      .transformDirection(partMesh.matrixWorld)
      .normalize();
    const raycaster = this.decalRaycaster;
    raycaster.set(rayOrigin, rayDirection);
    raycaster.near = 0;
    raycaster.far = far;
    raycaster.firstHitOnly = true;
    const hit = raycaster.intersectObject(partMesh, false)[0] || null;
    if (!hit) return null;
    const worldPoint = hit.point.clone();
    const localPoint = partMesh.worldToLocal(worldPoint.clone());
    const faceNormal = hit.face?.normal?.clone?.() || new THREE.Vector3(0, 1, 0);
    return {
      ...hit,
      object: partMesh,
      point: localPoint,
      faceNormal,
      distance: hit.distance,
      faceIndex: hit.faceIndex,
    };
  }

  raycastVisiblePartsLocal(origin, direction, faceFilter = null, far = Infinity) {
    const activeParts = (this.partMeshes || []).filter(
      (partMesh) => partMesh.visible !== false,
    );
    if (!activeParts.length) return null;
    const rayOrigin = origin.clone();
    const rayDirection = direction.clone().normalize();
    const raycaster = this.decalRaycaster;
    raycaster.set(rayOrigin, rayDirection);
    raycaster.near = 0;
    raycaster.far = far;
    raycaster.firstHitOnly = true;
    const hit = raycaster.intersectObjects(activeParts, false)[0] || null;
    if (!hit) return null;
    const partMesh = hit.object;
    const localPoint = partMesh.worldToLocal(hit.point.clone());
    const faceNormal = hit.face?.normal?.clone?.() || new THREE.Vector3(0, 1, 0);
    return {
      ...hit,
      object: partMesh,
      point: localPoint,
      faceNormal,
      distance: hit.distance,
      faceIndex: hit.faceIndex,
    };
  }

  getVisibleCombinedGeometry() {
    const activeParts = (this.partMeshes || []).filter(
      (partMesh) => partMesh.visible !== false,
    );
    if (!activeParts.length) return null;
    const cacheKey = `${this._visibleVersion || 0}:${activeParts.length}`;
    if (this._combinedCacheKey === cacheKey && this._combinedCacheGeometry) {
      return this._combinedCacheGeometry;
    }
    const positions = [];
    const uvs = [];
    const indices = [];
    for (const partMesh of activeParts) {
      const geometry = partMesh.geometry;
      const position = geometry.getAttribute('position');
      const uv = geometry.getAttribute('uv');
      const index = geometry.getIndex();
      const offset = positions.length / 3;
      for (let i = 0; i < position.count; i += 1) {
        positions.push(position.getX(i), position.getY(i), position.getZ(i));
        uvs.push(uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0);
      }
      if (index) {
        for (let i = 0; i < index.count; i += 1) {
          indices.push(index.getX(i) + offset);
        }
      } else {
        for (let i = 0; i < position.count; i += 1) indices.push(i + offset);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    this._combinedCacheKey = cacheKey;
    this._combinedCacheGeometry?.dispose();
    this._combinedCacheGeometry = geometry;
    return geometry;
  }

  raycastNDC(ndc, faceFilter = null) {
    if (!this.mesh) return null;
    this.raycaster.firstHitOnly = true;
    this.raycaster.near = 0;
    this.raycaster.far = Infinity;
    this.raycaster.setFromCamera(ndc, this.camera);
    if (this.partMeshes?.length) {
      const activeParts = this.partMeshes.filter(
        (partMesh) => partMesh.visible !== false,
      );
      const hits = this.raycaster.intersectObjects(activeParts, false);
      if (!faceFilter) return hits[0] || null;
      return (
        hits.find(
          (hit) =>
            hit.faceIndex == null || faceFilter(hit.faceIndex, hit),
        ) || null
      );
    }
    const first = this.raycaster.intersectObject(this.mesh, false)[0] || null;
    if (!first || !faceFilter || first.faceIndex == null || faceFilter(first.faceIndex)) {
      return first;
    }
    this.raycaster.firstHitOnly = false;
    this.raycaster.setFromCamera(ndc, this.camera);
    const all = this.raycaster.intersectObject(this.mesh, false);
    return (
      all.find(
        (hit) => hit.faceIndex == null || faceFilter(hit.faceIndex),
      ) || null
    );
  }

  getIntersection(clientX, clientY, faceFilter = null) {
    return this.raycastNDC(this.pointerToNDC(clientX, clientY), faceFilter);
  }

  getIntersectionAtUVOffset(clientX, clientY, dxPixels, dyPixels) {
    return this.getIntersection(clientX + dxPixels, clientY + dyPixels);
  }

  _updateCameraTween(now) {
    if (!this.cameraTween) return;
    const tween = this.cameraTween;
    const raw = clamp((now - tween.start) / tween.duration, 0, 1);
    const t = easeInOutCubic(raw);
    this.camera.position.lerpVectors(tween.fromPosition, tween.toPosition, t);
    this.controls.target.lerpVectors(tween.fromTarget, tween.toTarget, t);
    if (raw >= 1) this.cameraTween = null;
    this.controls.update();
  }

  drawAxisGizmo() {
    if (!this.axisCanvas || !this.axisCtx) return;
    const ctx = this.axisCtx;
    const width = this.axisCanvas.width;
    const height = this.axisCanvas.height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const size = 88;
    const cx = size / 2;
    const cy = size / 2;
    const radius = 25;
    const inverse = this.camera.quaternion.clone().invert();
    const axes = [
      { dir: new THREE.Vector3(1, 0, 0).applyQuaternion(inverse), color: '#d36e59', label: 'X' },
      { dir: new THREE.Vector3(0, 1, 0).applyQuaternion(inverse), color: '#95b78f', label: 'Y' },
      { dir: new THREE.Vector3(0, 0, 1).applyQuaternion(inverse), color: '#709ab6', label: 'Z' },
    ];
    axes.sort((a, b) => a.dir.z - b.dir.z);
    ctx.lineCap = 'round';
    for (const axis of axes) {
      const x = cx + axis.dir.x * radius;
      const y = cy - axis.dir.y * radius;
      ctx.globalAlpha = axis.dir.z > 0 ? 0.42 : 0.95;
      ctx.strokeStyle = axis.color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.fillStyle = axis.color;
      ctx.beginPath();
      ctx.arc(x, y, 2.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.font = '600 8px Rajdhani, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const labelX = cx + axis.dir.x * (radius + 9);
      const labelY = cy - axis.dir.y * (radius + 8);
      ctx.fillStyle = axis.color;
      ctx.fillText(axis.label, labelX, labelY);
    }
    ctx.strokeStyle = 'rgba(200,209,197,.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, 31, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(231,227,215,.55)';
    ctx.beginPath();
    ctx.arc(cx, cy, 1.8, 0, Math.PI * 2);
    ctx.fill();
  }

  captureBlob() {
    this.renderer.render(this.scene, this.camera);
    const source = this.renderer.domElement;
    const width = source.width;
    const height = source.height;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, '#1d2424');
    gradient.addColorStop(0.5, '#151a1a');
    gradient.addColorStop(1, '#0f1313');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    const glow = ctx.createRadialGradient(width * 0.5, height * 0.42, 0, width * 0.5, height * 0.42, width * 0.6);
    glow.addColorStop(0, 'rgba(132,145,124,.16)');
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(source, 0, 0);
    const dpr = width / Math.max(1, this.container.clientWidth);
    ctx.fillStyle = 'rgba(224,169,78,.9)';
    ctx.fillRect(28 * dpr, height - 49 * dpr, 22 * dpr, 2 * dpr);
    ctx.fillStyle = 'rgba(231,227,215,.72)';
    ctx.font = `600 ${12 * dpr}px Rajdhani, sans-serif`;
    ctx.fillText('HANGAR / WT SKIN STUDIO', 60 * dpr, height - 42 * dpr);
    ctx.fillStyle = 'rgba(185,191,180,.38)';
    ctx.font = `500 ${9 * dpr}px Rajdhani, sans-serif`;
    ctx.fillText(
      `${new Date().toISOString().slice(0, 10)}  ·  2048² SURFACE BAKE`,
      60 * dpr,
      height - 28 * dpr,
    );
    return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
  }

  _animate(now) {
    if (this._disposed) return;
    requestAnimationFrame(this._animate);
    const delta = Math.min(0.05, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    if (this.autoRotate && this.mesh && !this.isPainting) {
      this.mesh.rotation.y += delta * 0.22;
      this.mesh.updateMatrixWorld(true);
    }
    if (this.cameraTween) this._updateCameraTween(now);
    this.controls.update();
    this._syncFloorVisibility();
    this.renderer.render(this.scene, this.camera);
    this.drawAxisGizmo();
  }

  disposeModelGeometry() {
    this.disposeDisplayMesh();
    if (this.mesh) {
      this.mesh.geometry.disposeBoundsTree?.();
      this.mesh.geometry.dispose?.();
      this.modelRoot.remove(this.mesh);
      this.mesh = null;
    }
    if (this.wireOverlay) {
      this.wireOverlay.material.dispose?.();
      if (this.wireOverlay.parent) this.wireOverlay.parent.remove(this.wireOverlay);
      this.wireOverlay = null;
    }
  }

  dispose() {
    this._disposed = true;
    this.resizeObserver?.disconnect();
    this.controls.dispose();
    this._disposePartOverlay();
    this.disposeDisplayMesh();
    this.disposeModelGeometry();
    this.texture?.dispose();
    this.material?.dispose();
    this.scene.environment?.dispose?.();
    this.scene.traverse((object) => {
      object.geometry?.dispose?.();
      if (Array.isArray(object.material)) object.material.forEach((mat) => mat.dispose?.());
      else object.material?.dispose?.();
    });
    this.renderer.dispose();
  }
}

