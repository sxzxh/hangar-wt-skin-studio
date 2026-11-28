import { clamp } from './ui.js';

function makeCanvas(size, fill = null) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  if (fill) {
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, size, size);
  }
  return canvas;
}

function makeId(prefix = 'layer') {
  return `${prefix}-${crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
}

/**
 * Stack of 2D paint layers composited into one square texture.
 * Painting is previewed through a temporary overlay so brush opacity stays
 * constant for the whole stroke instead of building up at every dab.
 */
export class LayerStack {
  /**
   * @param {number} size
   * @param {{onCompositeChange?:Function,onLayersChange?:Function,onActiveChange?:Function}} callbacks
   */
  constructor(size, callbacks = {}) {
    this.size = size;
    this.layers = [];
    this.activeId = null;
    this.compositeCanvas = makeCanvas(size);
    this.compositeCtx = this.compositeCanvas.getContext('2d', { willReadFrequently: false });
    this.tempCanvas = makeCanvas(size);
    this.overlay = null;
    this.callbacks = callbacks;
    this._compositeScheduled = false;
    this._thumbScheduled = false;
    this._destroyed = false;
  }

  get active() {
    return this.layers.find((layer) => layer.id === this.activeId) || null;
  }

  get activeIndex() {
    return this.layers.findIndex((layer) => layer.id === this.activeId);
  }

  getLayer(id) {
    return this.layers.find((layer) => layer.id === id) || null;
  }

  emitComposite() {
    this.callbacks.onCompositeChange?.(this.compositeCanvas);
  }

  emitLayers() {
    this.callbacks.onLayersChange?.(this.layers, this.activeId);
  }

  emitActive() {
    this.callbacks.onActiveChange?.(this.active);
    this.emitLayers();
  }

  requestComposite() {
    if (this._compositeScheduled || this._destroyed) return;
    this._compositeScheduled = true;
    requestAnimationFrame(() => {
      this._compositeScheduled = false;
      if (this._destroyed) return;
      this.render();
      this.emitComposite();
    });
  }

  render() {
    if (this._destroyed) return;
    const ctx = this.compositeCtx;
    const { width, height } = this.compositeCanvas;
    ctx.save();
    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = false;
    for (const layer of this.layers) {
      if (!layer.visible) continue;
      const hasOverlay = this.overlay && this.overlay.layerId === layer.id;
      if (!hasOverlay) {
        ctx.globalAlpha = clamp(layer.opacity, 0, 1);
        ctx.globalCompositeOperation = layer.blend || 'source-over';
        ctx.drawImage(layer.canvas, 0, 0);
        continue;
      }
      const tctx = this.tempCanvas.getContext('2d');
      tctx.clearRect(0, 0, width, height);
      tctx.globalAlpha = 1;
      tctx.globalCompositeOperation = 'source-over';
      tctx.drawImage(layer.canvas, 0, 0);
      tctx.globalAlpha = clamp(this.overlay.opacity, 0, 1);
      tctx.globalCompositeOperation = this.overlay.mode === 'erase' ? 'destination-out' : 'source-over';
      tctx.drawImage(this.overlay.canvas, 0, 0);
      tctx.globalAlpha = 1;
      tctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = clamp(layer.opacity, 0, 1);
      ctx.globalCompositeOperation = layer.blend || 'source-over';
      ctx.drawImage(this.tempCanvas, 0, 0);
    }
    ctx.restore();
  }

  setOverlay(overlay) {
    this.overlay = overlay;
    this.requestComposite();
  }

  /** Notify listeners after a tool draws directly into the active layer. */
  commitDirectPaint() {
    this.render();
    this.emitComposite();
  }

  updateOverlay() {
    this.requestComposite();
  }

  clearOverlay({ render = true } = {}) {
    this.overlay = null;
    if (render) this.requestComposite();
  }

  /**
   * Permanently apply the preview overlay to its layer.
   * Returns true when an overlay existed.
   */
  bakeOverlay() {
    const overlay = this.overlay;
    if (!overlay) return false;
    const layer = this.getLayer(overlay.layerId);
    this.overlay = null;
    if (!layer) {
      this.requestComposite();
      return false;
    }
    const ctx = layer.canvas.getContext('2d');
    ctx.save();
    ctx.globalAlpha = clamp(overlay.opacity, 0, 1);
    ctx.globalCompositeOperation = overlay.mode === 'erase' ? 'destination-out' : 'source-over';
    ctx.drawImage(overlay.canvas, 0, 0);
    ctx.restore();
    this.render();
    this.emitComposite();
    return true;
  }

  discardOverlay() {
    this.overlay = null;
    this.requestComposite();
  }

  reset(baseCanvas, { baseName = '原始涂装', baseLocked = true } = {}) {
    this.overlay = null;
    this.disposeLayers();
    const base = this.createLayerObject({
      name: baseName,
      canvas: baseCanvas || makeCanvas(this.size),
      locked: baseLocked,
      opacity: 1,
      visible: true,
      blend: 'source-over',
    });
    this.layers = [base];
    this.activeId = base.id;
    const paint = this.addLayerObject({
      name: '涂装图层 01',
      canvas: makeCanvas(this.size),
      activate: false,
    });
    this.activeId = paint.id;
    this.render();
    this.emitComposite();
    this.emitLayers();
    this.emitActive();
  }

  /**
   * Restore an existing project's render-ready layers without adding a default
   * base/paint pair. Canvases are owned by the stack from this point on.
   */
  restoreLayers(entries, activeIndex = 0) {
    this.overlay = null;
    this.disposeLayers();
    this.layers = entries.map((entry) => {
      const layer = this.createLayerObject({
        name: entry.name,
        canvas: entry.canvas,
        locked: Boolean(entry.locked),
        opacity: entry.opacity ?? 1,
        visible: entry.visible !== false,
        blend: entry.blend || 'source-over',
      });
      if (entry.decal) layer.decal = { ...entry.decal };
      return layer;
    });
    const index = clamp(activeIndex, 0, Math.max(0, this.layers.length - 1));
    this.activeId = this.layers[index]?.id || null;
    this.render();
    this.emitComposite();
    this.emitLayers();
    this.emitActive();
  }

  disposeLayers() {
    this.layers.forEach((layer) => {
      layer.canvas.width = 1;
      layer.canvas.height = 1;
    });
    this.layers = [];
  }

  createLayerObject({ name, canvas, locked = false, opacity = 1, visible = true, blend = 'source-over' }) {
    return {
      id: makeId(),
      name,
      canvas,
      locked,
      visible,
      opacity: clamp(opacity, 0, 1),
      blend,
      createdAt: Date.now(),
    };
  }

  addLayerObject({ name, canvas, activate = true, aboveActive = true }) {
    const layer = this.createLayerObject({
      name,
      canvas: canvas || makeCanvas(this.size),
      locked: false,
      opacity: 1,
      visible: true,
      blend: 'source-over',
    });
    let index = this.activeIndex;
    if (index < 0) index = this.layers.length - 1;
    if (!aboveActive) index -= 1;
    index = clamp(index + 1, 0, this.layers.length);
    this.layers.splice(index, 0, layer);
    if (activate) this.activeId = layer.id;
    return layer;
  }

  addLayer({ name = null, fill = null, image = null, activate = true, aboveActive = true } = {}) {
    const number = this.layers.filter((layer) => layer.name.startsWith('涂装图层')).length + 1;
    const canvas = makeCanvas(this.size);
    if (fill) {
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, this.size, this.size);
    }
    if (image) {
      canvas.getContext('2d').drawImage(image, 0, 0, this.size, this.size);
    }
    const layer = this.addLayerObject({
      name: name || `涂装图层 ${String(number).padStart(2, '0')}`,
      canvas,
      activate,
      aboveActive,
    });
    this.render();
    this.emitComposite();
    this.emitLayers();
    if (activate) this.emitActive();
    return layer;
  }

  addImportedLayer(name, canvas) {
    const layer = this.addLayerObject({ name, canvas, activate: true });
    this.activeId = layer.id;
    this.render();
    this.emitComposite();
    this.emitLayers();
    this.emitActive();
    return layer;
  }

  setActive(id) {
    if (!this.getLayer(id) || id === this.activeId) return;
    this.activeId = id;
    this.emitActive();
  }

  setVisible(id, visible) {
    const layer = this.getLayer(id);
    if (!layer) return;
    layer.visible = visible;
    this.render();
    this.emitComposite();
    this.emitLayers();
    this.emitActive();
  }

  setLocked(id, locked) {
    const layer = this.getLayer(id);
    if (!layer) return;
    layer.locked = locked;
    this.emitLayers();
    this.emitActive();
  }

  setOpacity(id, opacity) {
    const layer = this.getLayer(id);
    if (!layer) return;
    layer.opacity = clamp(opacity, 0, 1);
    this.requestComposite();
  }

  setBlend(id, blend) {
    const layer = this.getLayer(id);
    if (!layer) return;
    layer.blend = blend || 'source-over';
    this.requestComposite();
  }

  rename(id, name) {
    const layer = this.getLayer(id);
    if (!layer) return;
    layer.name = String(name || '').trim().slice(0, 48) || '未命名图层';
    this.emitLayers();
    this.emitActive();
  }

  duplicate(id = this.activeId) {
    const layer = this.getLayer(id);
    if (!layer) return null;
    const copy = this.createLayerObject({
      name: `${layer.name} 副本`,
      canvas: makeCanvas(this.size),
      locked: false,
      opacity: layer.opacity,
      visible: layer.visible,
      blend: layer.blend,
    });
    copy.canvas.getContext('2d').drawImage(layer.canvas, 0, 0);
    const index = this.layers.findIndex((entry) => entry.id === id);
    this.layers.splice(index + 1, 0, copy);
    this.activeId = copy.id;
    this.render();
    this.emitComposite();
    this.emitLayers();
    this.emitActive();
    return copy;
  }

  remove(id = this.activeId) {
    if (this.layers.length <= 1) return false;
    const index = this.layers.findIndex((layer) => layer.id === id);
    if (index < 0) return false;
    const [removed] = this.layers.splice(index, 1);
    removed.canvas.width = 1;
    removed.canvas.height = 1;
    if (this.activeId === id) {
      const next = this.layers[Math.min(index, this.layers.length - 1)];
      this.activeId = next?.id || null;
    }
    if (this.overlay?.layerId === id) this.overlay = null;
    this.render();
    this.emitComposite();
    this.emitLayers();
    this.emitActive();
    return true;
  }

  mergeDown(id = this.activeId) {
    const index = this.layers.findIndex((layer) => layer.id === id);
    if (index <= 0) return false;
    const upper = this.layers[index];
    const lower = this.layers[index - 1];
    const ctx = lower.canvas.getContext('2d');
    ctx.save();
    ctx.globalAlpha = upper.visible ? upper.opacity : 0;
    ctx.globalCompositeOperation = upper.blend || 'source-over';
    ctx.drawImage(upper.canvas, 0, 0);
    ctx.restore();
    this.layers.splice(index, 1);
    upper.canvas.width = 1;
    upper.canvas.height = 1;
    this.activeId = lower.id;
    this.render();
    this.emitComposite();
    this.emitLayers();
    this.emitActive();
    return true;
  }

  move(id, direction) {
    const index = this.layers.findIndex((layer) => layer.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= this.layers.length) return false;
    const [layer] = this.layers.splice(index, 1);
    this.layers.splice(target, 0, layer);
    this.render();
    this.emitComposite();
    this.emitLayers();
    return true;
  }

  fillLayer(id, color, alpha = 1) {
    const layer = this.getLayer(id);
    if (!layer) return false;
    const ctx = layer.canvas.getContext('2d');
    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, this.size, this.size);
    ctx.restore();
    this.render();
    this.emitComposite();
    return true;
  }

  sampleComposite(tx, ty) {
    const x = clamp(Math.round(tx), 0, this.size - 1);
    const y = clamp(Math.round(ty), 0, this.size - 1);
    return this.compositeCtx.getImageData(x, y, 1, 1).data;
  }

  drawLayerThumbnail(layer, targetCanvas, size = 42) {
    if (!layer || !targetCanvas) return;
    targetCanvas.width = size;
    targetCanvas.height = size;
    const ctx = targetCanvas.getContext('2d');
    ctx.clearRect(0, 0, size, size);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(layer.canvas, 0, 0, this.size, this.size, 0, 0, size, size);
  }

  getThumbnail(layer, size = 42) {
    const canvas = makeCanvas(size);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(layer.canvas, 0, 0, this.size, this.size, 0, 0, size, size);
    return canvas;
  }

  destroy() {
    this._destroyed = true;
    this.overlay = null;
    this.disposeLayers();
    this.compositeCanvas.width = 1;
    this.compositeCanvas.height = 1;
    this.tempCanvas.width = 1;
    this.tempCanvas.height = 1;
  }
}
