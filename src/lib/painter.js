import * as THREE from 'three';
import { clamp, hexToRgb, rgbToHex } from './ui.js';

function makeCanvas(size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
  if (Math.abs(d) < 1e-12) return false;
  const a = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / d;
  const b = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / d;
  return a >= -1e-7 && b >= -1e-7 && a + b <= 1 + 1e-7;
}

/**
 * Handles model-space painting: raycasts into the viewport, projects pointer
 * motion into UV space and draws into the active layer.
 */
export class Painter {
  constructor(options) {
    this.viewer = options.viewer;
    this.stage = options.stage;
    this.canvas = options.canvas;
    this.cursor = options.cursor;
    this.cursorLabel = options.cursorLabel;
    this.cursorStampImage = options.cursorStampImage;
    this.getLayerStack = options.getLayerStack;
    this.getTool = options.getTool;
    this.getBrush = options.getBrush;
    this.getStamp = options.getStamp;
    this.getStampMode = options.getStampMode || (() => 'project');
    this.getEtchBrushSize = options.getEtchBrushSize || (() => 48);
    this.getFill = options.getFill;
    this.getAssetLibrary = options.getAssetLibrary;
    this.getChartMask = options.getChartMask;
    this.onPlaceDecal = options.onPlaceDecal || null;
    this.isFaceAllowed = options.isFaceAllowed || (() => true);
    this.isBusy = options.isBusy || (() => false);
    this.isViewOverride = options.isViewOverride || (() => false);
    this.toasts = options.toasts;
    this.callbacks = options.callbacks || {};
    this.pointerInside = false;
    this.cursorVisible = false;
    this.lastClientX = 0;
    this.lastClientY = 0;
    this.stroke = null;
    this.tipCache = new Map();
    this._down = this._onPointerDown.bind(this);
    this._move = this._onPointerMove.bind(this);
    this._up = this._onPointerUp.bind(this);
    this._cancel = this._onPointerCancel.bind(this);
    this._leave = this._onPointerLeave.bind(this);
    this._enter = this._onPointerEnter.bind(this);
    this.canvas.addEventListener('pointerdown', this._down, { passive: false });
    this.canvas.addEventListener('pointermove', this._move, { passive: false });
    this.canvas.addEventListener('pointerup', this._up);
    this.canvas.addEventListener('pointercancel', this._cancel);
    this.canvas.addEventListener('pointerleave', this._leave);
    this.canvas.addEventListener('pointerenter', this._enter);
    this._blur = () => {
      if (this.stroke) this.cancelStroke('窗口失去焦点，笔触已取消');
      this.hideCursor();
    };
    window.addEventListener('blur', this._blur);
  }

  get isDrawing() {
    return Boolean(this.stroke);
  }

  get layerStack() {
    return this.getLayerStack();
  }

  get tool() {
    return this.getTool();
  }

  get brush() {
    return this.getBrush();
  }

  get stampSettings() {
    return this.getStamp();
  }

  get fillSettings() {
    return this.getFill();
  }

  canPaint(showToast = true) {
    const stack = this.layerStack;
    if (!stack) {
      if (showToast) this.toasts?.error('尚未加载可绘制的模型');
      return null;
    }
    const layer = stack.active;
    if (!layer) {
      if (showToast) this.toasts?.error('请先选择一个图层');
      return null;
    }
    if (layer.hidden) {
      if (showToast) this.toasts?.error('当前图层已隐藏，无法绘制');
      return null;
    }
    if (layer.locked) {
      if (showToast) this.toasts?.error(`「${layer.name}」已锁定，请先解锁图层`);
      return null;
    }
    if (!layer.visible) {
      if (showToast) this.toasts?.error('当前图层不可见，无法绘制');
      return null;
    }
    return layer;
  }

  isToolPaintable(tool = this.tool) {
    return ['brush', 'eraser', 'fill', 'picker', 'stamp'].includes(tool);
  }

  isCursorTool(tool = this.tool) {
    return ['brush', 'eraser', 'stamp'].includes(tool);
  }

  _onPointerDown(event) {
    if (event.button !== 0 && event.pointerType !== 'touch') return;
    if (this.isBusy() || this.isViewOverride() || this.tool === 'view' || !this.isToolPaintable()) return;
    if (this.stroke || this.stamping) return;
    this.lastClientX = event.clientX;
    this.lastClientY = event.clientY;
    this.pointerInside = true;
    this._positionCursor(event.clientX, event.clientY);
    event.preventDefault();
    this.callbacks.onInteractionStart?.();

    if (event.altKey && this.tool !== 'picker') {
      this.pickColor(event.clientX, event.clientY);
      return;
    }

    switch (this.tool) {
      case 'brush':
      case 'eraser':
        this._beginStroke(event);
        break;
      case 'fill':
        this.fillAt(event.clientX, event.clientY, { wholeLayer: event.shiftKey });
        break;
      case 'picker':
        this.pickColor(event.clientX, event.clientY);
        break;
      case 'stamp':
        this.stampAt(event.clientX, event.clientY);
        break;
      default:
        break;
    }
  }

  _onPointerMove(event) {
    this.lastClientX = event.clientX;
    this.lastClientY = event.clientY;
    if (event.pointerType !== 'touch') this.pointerInside = true;
    if (this.stroke) {
      event.preventDefault();
      this._extendStroke(event);
    }
    this._updateCursorVisibility();
    if (this.cursorVisible) this._positionCursor(event.clientX, event.clientY);
  }

  _onPointerUp(event) {
    if (!this.stroke) return;
    if (this.stroke.pointerId !== event.pointerId) return;
    event.preventDefault();
    const dx = event.clientX - this.stroke.lastInputX;
    const dy = event.clientY - this.stroke.lastInputY;
    if (Math.hypot(dx, dy) > 0.75) {
      this._paintStampAt(event.clientX, event.clientY, this._pressureFor(event));
    }
    this._finishStroke();
    try {
      this.canvas.releasePointerCapture(event.pointerId);
    } catch {
      /* pointer may already be released */
    }
    this.callbacks.onInteractionEnd?.();
  }

  _onPointerCancel(event) {
    if (this.stroke) {
      this.cancelStroke('笔触已取消');
    }
    this.callbacks.onInteractionEnd?.();
  }

  _onPointerLeave() {
    this.pointerInside = false;
    if (this.stroke) return;
    this.hideCursor();
  }

  _onPointerEnter(event) {
    this.pointerInside = true;
    this.lastClientX = event.clientX;
    this.lastClientY = event.clientY;
    this._updateCursorVisibility();
    if (this.cursorVisible) this._positionCursor(event.clientX, event.clientY);
  }

  _pressureFor(event) {
    if (!this.callbacks.pressureEnabled?.() || event.pointerType !== 'pen') return 1;
    return clamp(event.pressure || 0.5, 0.04, 1);
  }

  _beginStroke(event) {
    const layer = this.canPaint();
    if (!layer) return;
    const stack = this.layerStack;
    const brush = this.brush;
    const mode = this.tool === 'eraser' ? 'erase' : 'paint';
    const strokeCanvas = makeCanvas(stack.size);
    const beforeCanvas = makeCanvas(stack.size);
    beforeCanvas.getContext('2d').drawImage(layer.canvas, 0, 0);
    const pressure = this._pressureFor(event);
    const sizeScale = 0.55 + pressure * 0.45;
    const effectiveDiameter = Math.max(1, brush.size * sizeScale);
    const spacing = Math.max(1, effectiveDiameter * (brush.spacing / 100) * 0.72);
    const tip = this._getTip(mode === 'erase' ? '#ffffff' : brush.color, brush.hardness);
    this.stroke = {
      pointerId: event.pointerId,
      layerId: layer.id,
      stack,
      layer,
      mode,
      strokeCanvas,
      ctx: strokeCanvas.getContext('2d'),
      beforeCanvas,
      brush: { ...brush },
      sizeScale,
      effectiveDiameter,
      spacing,
      flow: clamp(brush.flow, 0.01, 1) * (0.35 + pressure * 0.65),
      opacity: clamp(brush.opacity, 0, 1),
      tip,
      bbox: null,
      lastInputX: event.clientX,
      lastInputY: event.clientY,
      texPerScreen: 0.002,
      dabs: 0,
    };
    stack.setOverlay({
      canvas: strokeCanvas,
      mode,
      opacity: this.stroke.opacity,
      layerId: layer.id,
    });
    this.viewer.setPainting(true);
    this.callbacks.onStrokeStart?.(mode);
    this.callbacks.onLayerIntent?.();
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      /* pointer capture can be unavailable on synthetic input */
    }
    this._paintStampAt(event.clientX, event.clientY, pressure);
  }

  _extendStroke(event) {
    const stroke = this.stroke;
    const brush = stroke.brush;
    const startX = stroke.lastInputX;
    const startY = stroke.lastInputY;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    const distance = Math.hypot(dx, dy);
    if (distance < 0.2) return;
    const steps = Math.max(1, Math.ceil(distance / Math.max(1, stroke.spacing)));
    const pressure = this._pressureFor(event);
    for (let index = 1; index <= steps; index += 1) {
      const t = index / steps;
      this._paintStampAt(startX + dx * t, startY + dy * t, pressure, index === steps);
    }
    stroke.lastInputX = event.clientX;
    stroke.lastInputY = event.clientY;
    stroke.stack.updateOverlay();
  }

  _finishStroke() {
    const stroke = this.stroke;
    if (!stroke) return;
    this.stroke = null;
    stroke.stack.bakeOverlay();
    let entry = null;
    if (stroke.bbox) {
      entry = this._makePatchHistory(stroke.layer, stroke.beforeCanvas, stroke.bbox, stroke.mode === 'erase' ? '橡皮笔触' : '画笔笔触');
    }
    this.viewer.setPainting(false);
    this.callbacks.onStrokeEnd?.();
    this.callbacks.onLayerPainted?.(stroke.layer, { history: Boolean(entry) });
    if (entry) this.callbacks.onHistory?.(entry);
    this._updateCursorVisibility();
  }

  cancelStroke(message = '') {
    if (!this.stroke) return;
    const stroke = this.stroke;
    this.stroke = null;
    stroke.stack.discardOverlay();
    this.viewer.setPainting(false);
    this.callbacks.onStrokeEnd?.();
    if (message) this.toasts?.show(message);
  }

  _getTip(color, hardness) {
    const key = `${color}-${Math.round(clamp(hardness, 0, 1) * 50)}`;
    if (this.tipCache.has(key)) return this.tipCache.get(key);
    const size = 256;
    const canvas = makeCanvas(size);
    const ctx = canvas.getContext('2d');
    const rgb = hexToRgb(color);
    const colorString = `${rgb.r}, ${rgb.g}, ${rgb.b}`;
    const radial = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    const inner = clamp(0.02 + hardness * 0.94, 0.02, 0.97);
    radial.addColorStop(0, `rgba(${colorString}, 1)`);
    radial.addColorStop(Math.min(0.97, inner * 0.5), `rgba(${colorString}, .99)`);
    radial.addColorStop(inner, `rgba(${colorString}, .88)`);
    radial.addColorStop(Math.min(0.995, inner + (1 - inner) * 0.42), `rgba(${colorString}, .4)`);
    radial.addColorStop(1, `rgba(${colorString}, 0)`);
    ctx.fillStyle = radial;
    ctx.fillRect(0, 0, size, size);
    const entry = canvas;
    this.tipCache.set(key, entry);
    if (this.tipCache.size > 18) {
      const oldestKey = this.tipCache.keys().next().value;
      this.tipCache.delete(oldestKey);
    }
    return entry;
  }

  _castScreen(screenX, screenY) {
    return this.viewer.getIntersection(screenX, screenY, this.isFaceAllowed);
  }

  /**
   * Build the local screen-space -> UV Jacobian for the hit triangle.
   * This keeps both brush and decals aligned with what is visible under the
   * cursor, even when a chart is rotated or anisotropically packed.
   */
  _getUvGradient(hit) {
    const mesh = this.viewer?.mesh;
    const face = hit?.face;
    const geometry = mesh?.geometry;
    if (!mesh || !face || !geometry || !hit.uv) return null;
    const position = geometry.getAttribute('position');
    const uv = geometry.getAttribute('uv');
    if (!position || !uv) return null;
    const camera = this.viewer.camera;
    const rect = this.viewer.canvas.getBoundingClientRect();
    const ids = [face.a, face.b, face.c];
    if (ids.some((id) => !Number.isInteger(id))) return null;
    const points = [];
    const temp = new THREE.Vector3();
    for (const id of ids) {
      temp.fromBufferAttribute(position, id).applyMatrix4(mesh.matrixWorld).project(camera);
      if (!Number.isFinite(temp.x) || !Number.isFinite(temp.y)) return null;
      points.push({
        x: (temp.x * 0.5 + 0.5) * rect.width,
        y: (-temp.y * 0.5 + 0.5) * rect.height,
        u: uv.getX(id),
        v: uv.getY(id),
      });
    }
    const [a, b, c] = points;
    const denom = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
    if (Math.abs(denom) < 1e-5) return null;
    const inv = 1 / denom;
    const dw0dx = (b.y - c.y) * inv;
    const dw1dx = (c.y - a.y) * inv;
    const dw0dy = (c.x - b.x) * inv;
    const dw1dy = (a.x - c.x) * inv;
    const du_dx = dw0dx * a.u + dw1dx * b.u - (dw0dx + dw1dx) * c.u;
    const du_dy = dw0dy * a.u + dw1dy * b.u - (dw0dy + dw1dy) * c.u;
    const dv_dx = dw0dx * a.v + dw1dx * b.v - (dw0dx + dw1dx) * c.v;
    const dv_dy = dw0dy * a.v + dw1dy * b.v - (dw0dy + dw1dy) * c.v;
    if (![du_dx, du_dy, dv_dx, dv_dy].every(Number.isFinite)) return null;
    return { du_dx, du_dy, dv_dx, dv_dy };
  }

  _mapScreenVector(gradient, x, y) {
    return {
      u: gradient.du_dx * x + gradient.du_dy * y,
      v: gradient.dv_dx * x + gradient.dv_dy * y,
    };
  }

  /**
   * Paint one brush dab. The radial tip is transformed by the local UV Jacobian
   * so it remains circular from the camera's point of view.
   */
  _paintStampAt(screenX, screenY, pressure) {
    const stroke = this.stroke;
    if (!stroke) return;
    const hit = this._castScreen(screenX, screenY);
    if (!hit?.uv) return;
    const gradient = this._getUvGradient(hit);
    if (!gradient) return;
    const size = stroke.stack.size;
    const screenRadius = Math.max(0.5, (stroke.brush.size / 2) * (0.55 + pressure * 0.45));
    const axisU = this._mapScreenVector(gradient, screenRadius, 0);
    const axisV = this._mapScreenVector(gradient, 0, screenRadius);
    let ux = axisU.u * size;
    let uy = axisU.v * size;
    let vx = axisV.u * size;
    let vy = axisV.v * size;
    const extent = Math.max(Math.hypot(ux, uy), Math.hypot(vx, vy));
    const maxExtent = size * 0.24;
    if (extent > maxExtent) {
      const scale = maxExtent / extent;
      ux *= scale;
      uy *= scale;
      vx *= scale;
      vy *= scale;
    }
    if (Math.hypot(ux, uy) < 0.35 && Math.hypot(vx, vy) < 0.35) return;
    const centerX = hit.uv.x * size;
    const centerY = hit.uv.y * size;
    const ctx = stroke.ctx;
    const pad = 2;
    stroke.bbox = this._unionBox(
      stroke.bbox,
      centerX - Math.abs(ux) - Math.abs(vx) - pad,
      centerY - Math.abs(uy) - Math.abs(vy) - pad,
      centerX + Math.abs(ux) + Math.abs(vx) + pad,
      centerY + Math.abs(uy) + Math.abs(vy) + pad,
      size,
    );
    ctx.save();
    ctx.globalAlpha = clamp(stroke.flow, 0.01, 1);
    ctx.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(centerX, centerY);
    ctx.transform(ux * 2, uy * 2, vx * 2, vy * 2, 0, 0);
    ctx.drawImage(stroke.tip, -0.5, -0.5, 1, 1);
    ctx.restore();
    stroke.dabs += 1;
    stroke.lastUv = { x: hit.uv.x, y: hit.uv.y };
    stroke.stack.updateOverlay();
  }

  _unionBox(box, x0, y0, x1, y1, size) {
    const minX = Math.max(0, Math.min(size, x0));
    const minY = Math.max(0, Math.min(size, y0));
    const maxX = Math.max(0, Math.min(size, x1));
    const maxY = Math.max(0, Math.min(size, y1));
    if (maxX <= minX || maxY <= minY) return box;
    if (!box) return { x0: minX, y0: minY, x1: maxX, y1: maxY };
    return {
      x0: Math.min(box.x0, minX),
      y0: Math.min(box.y0, minY),
      x1: Math.max(box.x1, maxX),
      y1: Math.max(box.y1, maxY),
    };
  }

  _makePatchHistory(layer, beforeCanvas, bbox, label) {
    const stack = this.stroke?.stack || this.layerStack;
    const size = stack?.size || layer.canvas.width;
    const x = clamp(Math.floor(bbox.x0) - 2, 0, size - 1);
    const y = clamp(Math.floor(bbox.y0) - 2, 0, size - 1);
    const w = clamp(Math.ceil(bbox.x1 - bbox.x0) + 4, 1, size - x);
    const h = clamp(Math.ceil(bbox.y1 - bbox.y0) + 4, 1, size - y);
    const beforeCtx = beforeCanvas.getContext('2d', { willReadFrequently: true });
    const afterCtx = layer.canvas.getContext('2d', { willReadFrequently: true });
    let before;
    let after;
    try {
      before = beforeCtx.getImageData(x, y, w, h);
      after = afterCtx.getImageData(x, y, w, h);
    } catch (error) {
      console.warn('[HANGAR] Could not record paint history:', error);
      return null;
    }
    return {
      type: 'paint',
      layerId: layer.id,
      x,
      y,
      w,
      h,
      before,
      after,
      label,
      bytes: (before.data.byteLength + after.data.byteLength),
    };
  }

  _makeFullHistory(layer, beforeCanvas, label) {
    const size = layer.canvas.width;
    const beforeCtx = beforeCanvas.getContext('2d', { willReadFrequently: true });
    const afterCtx = layer.canvas.getContext('2d', { willReadFrequently: true });
    const before = beforeCtx.getImageData(0, 0, size, size);
    const after = afterCtx.getImageData(0, 0, size, size);
    return {
      type: 'paint',
      layerId: layer.id,
      x: 0,
      y: 0,
      w: size,
      h: size,
      before,
      after,
      label,
      bytes: before.data.byteLength + after.data.byteLength,
    };
  }

  /** Canvas2D flood fill bounded by the UV chart mask. */
  fillAt(screenX, screenY, { wholeLayer = false } = {}) {
    const layer = this.canPaint();
    if (!layer) return;
    const stack = this.layerStack;
    const size = stack.size;
    const brush = this.brush;
    const fill = this.fillSettings;
    const beforeCanvas = makeCanvas(size);
    beforeCanvas.getContext('2d').drawImage(layer.canvas, 0, 0);

    if (wholeLayer) {
      stack.fillLayer(layer.id, brush.color, fill.opacity);
      const entry = this._makeFullHistory(layer, beforeCanvas, '整层填充');
      this.callbacks.onLayerPainted?.(layer, { history: Boolean(entry) });
      if (entry) this.callbacks.onHistory?.(entry);
      this.callbacks.onLayerIntent?.();
      return;
    }

    const hit = this._castScreen(screenX, screenY);
    if (!hit?.uv) {
      this.toasts?.error('请点击模型表面的有效 UV 区域');
      return;
    }
    const mask = this.getChartMask?.();
    let sx = clamp(Math.floor(hit.uv.x * size), 0, size - 1);
    let sy = clamp(Math.floor(hit.uv.y * size), 0, size - 1);
    if (mask) {
      let found = false;
      const radius = 10;
      for (let r = 0; r <= radius && !found; r += 1) {
        for (let yy = -r; yy <= r && !found; yy += 1) {
          for (let xx = -r; xx <= r; xx += 1) {
            const x = sx + xx;
            const y = sy + yy;
            if (x < 0 || y < 0 || x >= size || y >= size) continue;
            if (mask[y * size + x]) {
              sx = x;
              sy = y;
              found = true;
              break;
            }
          }
        }
      }
      if (!found) {
        this.toasts?.error('没有命中可填充的 UV 区域');
        return;
      }
    }

    const ctx = layer.canvas.getContext('2d', { willReadFrequently: true });
    const imageData = ctx.getImageData(0, 0, size, size);
    const data = imageData.data;
    const visited = new Uint8Array(size * size);
    const queue = new Int32Array(size * size);
    let head = 0;
    let tail = 0;
    const startIndex = sy * size + sx;
    const startOffset = startIndex * 4;
    const sr = data[startOffset];
    const sg = data[startOffset + 1];
    const sb = data[startOffset + 2];
    const sa = data[startOffset + 3];
    const tolerance = clamp(fill.tolerance, 0, 255);
    const fillRgb = hexToRgb(brush.color);
    const fillAlpha = clamp(fill.opacity, 0, 1);

    const matches = (pixel) => {
      if (mask && !mask[pixel]) return false;
      const o = pixel * 4;
      return (
        Math.abs(data[o] - sr) <= tolerance &&
        Math.abs(data[o + 1] - sg) <= tolerance &&
        Math.abs(data[o + 2] - sb) <= tolerance &&
        Math.abs(data[o + 3] - sa) <= tolerance
      );
    };

    const blend = (pixel) => {
      const o = pixel * 4;
      if (fillAlpha >= 1) {
        data[o] = fillRgb.r;
        data[o + 1] = fillRgb.g;
        data[o + 2] = fillRgb.b;
        data[o + 3] = 255;
        return;
      }
      const da = data[o + 3] / 255;
      const outAlpha = fillAlpha + da * (1 - fillAlpha);
      if (outAlpha <= 0.0001) return;
      data[o] = Math.round((fillRgb.r * fillAlpha + data[o] * da * (1 - fillAlpha)) / outAlpha);
      data[o + 1] = Math.round((fillRgb.g * fillAlpha + data[o + 1] * da * (1 - fillAlpha)) / outAlpha);
      data[o + 2] = Math.round((fillRgb.b * fillAlpha + data[o + 2] * da * (1 - fillAlpha)) / outAlpha);
      data[o + 3] = Math.round(outAlpha * 255);
    };

    queue[tail++] = startIndex;
    visited[startIndex] = 1;
    while (head < tail) {
      const pixel = queue[head++];
      if (!matches(pixel)) continue;
      blend(pixel);
      const x = pixel % size;
      if (x > 0) {
        const next = pixel - 1;
        if (!visited[next]) {
          visited[next] = 1;
          queue[tail++] = next;
        }
      }
      if (x < size - 1) {
        const next = pixel + 1;
        if (!visited[next]) {
          visited[next] = 1;
          queue[tail++] = next;
        }
      }
      if (pixel >= size) {
        const next = pixel - size;
        if (!visited[next]) {
          visited[next] = 1;
          queue[tail++] = next;
        }
      }
      if (pixel < size * size - size) {
        const next = pixel + size;
        if (!visited[next]) {
          visited[next] = 1;
          queue[tail++] = next;
        }
      }
      if (tail >= queue.length - 4) break;
    }

    ctx.putImageData(imageData, 0, 0);
    stack.commitDirectPaint();
    const entry = this._makeFullHistory(layer, beforeCanvas, '油漆桶填充');
    this.callbacks.onLayerPainted?.(layer, { history: Boolean(entry) });
    if (entry) this.callbacks.onHistory?.(entry);
    this.callbacks.onLayerIntent?.();
    this.toasts?.success('已填充当前 UV 岛');
  }

  pickColor(screenX, screenY) {
    const hit = this._castScreen(screenX, screenY);
    if (!hit?.uv) {
      this.toasts?.show('未命中模型表面');
      return;
    }
    const stack = this.layerStack;
    if (!stack) return;
    const x = Math.floor(hit.uv.x * stack.size);
    const y = Math.floor(hit.uv.y * stack.size);
    const rgba = stack.sampleComposite(x, y);
    if (rgba[3] < 2) {
      this.toasts?.show('该位置没有可拾取的颜色');
      return;
    }
    const hex = rgbToHex(rgba[0], rgba[1], rgba[2]);
    this.callbacks.onColorPicked?.(hex);
    this.toasts?.show(`已拾取颜色 ${hex.toUpperCase()}`);
  }

  _prepareStampImage(image) {
    if (!this.stampImageCache) this.stampImageCache = new WeakMap();
    if (this.stampImageCache.has(image)) return this.stampImageCache.get(image);
    // Keep the source image at its native resolution. The old 1024 px cap
    // upscaled small decals (softening them) and downscaled large ones before
    // they ever reached the 4K paint layer.
    const maxSide = 4096;
    const naturalWidth = Math.max(1, image.naturalWidth || image.width || 1);
    const naturalHeight = Math.max(1, image.naturalHeight || image.height || 1);
    const scale = Math.min(1, maxSide / Math.max(naturalWidth, naturalHeight));
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height).data;
    const entry = { data, width, height, sourceWidth: image.width, sourceHeight: image.height };
    this.stampImageCache.set(image, entry);
    return entry;
  }

  /**
   * Project a decal through the current camera onto every surface sample in
   * its screen-space footprint. This wraps across UV seams and curved surfaces
   * instead of drawing a flat image into one chart.
   */
  async _projectStamp({ layer, image, screenX, screenY, stamp }) {
    const stack = this.layerStack;
    const size = stack.size;
    const centerHit = this._castScreen(screenX, screenY);
    if (!centerHit?.uv) {
      this.toasts?.error('请在模型表面放置贴花');
      return false;
    }
    const centerGradient = this._getUvGradient(centerHit);
    if (!centerGradient) {
      this.toasts?.error('表面过于倾斜，请调整视角后重试');
      return false;
    }
    const stampImage = this._prepareStampImage(image);
    const footprint = Math.max(8, Number(stamp.sizePx) || this.brush.size);
    const minHalf = Math.max(8, footprint / 2);
    const aspect = image.width / Math.max(1, image.height);
    let halfWidth = minHalf;
    let halfHeight = minHalf;
    if (aspect > 1) halfHeight = minHalf / aspect;
    else if (aspect < 1) halfWidth = minHalf * aspect;
    const angle = (stamp.rotation * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const halfAabbX = Math.abs(cos) * halfWidth + Math.abs(sin) * halfHeight;
    const halfAabbY = Math.abs(sin) * halfWidth + Math.abs(cos) * halfHeight;
    const minScreenX = Math.ceil(screenX - halfAabbX);
    const maxScreenX = Math.floor(screenX + halfAabbX);
    const minScreenY = Math.ceil(screenY - halfAabbY);
    const maxScreenY = Math.floor(screenY + halfAabbY);
    // Sample at one screen pixel until the footprint is very large. A 2 px
    // grid was visibly soft on high-resolution decals.
    const step = stamp.highQuality ? 1 : footprint > 900 ? 2 : 1;
    const texturePerPixel = Math.sqrt(
      Math.abs(
        centerGradient.du_dx * centerGradient.dv_dy - centerGradient.du_dy * centerGradient.dv_dx,
      ),
    ) * size;
    const splatRadius = clamp(texturePerPixel * step * 1.35, 1.35, 9);
    const tempCanvas = makeCanvas(size);
    const tempCtx = tempCanvas.getContext('2d', { willReadFrequently: true });
    const tempImage = tempCtx.createImageData(size, size);
    const tempData = tempImage.data;
    const beforeCanvas = makeCanvas(size);
    beforeCanvas.getContext('2d').drawImage(layer.canvas, 0, 0);
    let minX = size;
    let minY = size;
    let maxX = -1;
    let maxY = -1;
    let hits = 0;
    let samples = 0;

    const getSample = (u, v) => {
      const x = u * stampImage.width - 0.5;
      const y = v * stampImage.height - 0.5;
      const x0 = Math.floor(x);
      const y0 = Math.floor(y);
      const fx = x - x0;
      const fy = y - y0;
      const clampX = (value) => clamp(value, 0, stampImage.width - 1);
      const clampY = (value) => clamp(value, 0, stampImage.height - 1);
      const ax0 = clampX(x0);
      const ax1 = clampX(x0 + 1);
      const ay0 = clampY(y0);
      const ay1 = clampY(y0 + 1);
      const d = stampImage.data;
      const i00 = (ay0 * stampImage.width + ax0) * 4;
      const i10 = (ay0 * stampImage.width + ax1) * 4;
      const i01 = (ay1 * stampImage.width + ax0) * 4;
      const i11 = (ay1 * stampImage.width + ax1) * 4;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      return {
        r: d[i00] * w00 + d[i10] * w10 + d[i01] * w01 + d[i11] * w11,
        g: d[i00 + 1] * w00 + d[i10 + 1] * w10 + d[i01 + 1] * w01 + d[i11 + 1] * w11,
        b: d[i00 + 2] * w00 + d[i10 + 2] * w10 + d[i01 + 2] * w01 + d[i11 + 2] * w11,
        a: d[i00 + 3] * w00 + d[i10 + 3] * w10 + d[i01 + 3] * w01 + d[i11 + 3] * w11,
      };
    };

    const blendTempPixel = (offset, r, g, b, alpha) => {
      const dstA = tempData[offset + 3] / 255;
      const outA = alpha + dstA * (1 - alpha);
      if (outA <= 0.00001) return;
      tempData[offset] = (r * alpha + tempData[offset] * dstA * (1 - alpha)) / outA;
      tempData[offset + 1] = (g * alpha + tempData[offset + 1] * dstA * (1 - alpha)) / outA;
      tempData[offset + 2] = (b * alpha + tempData[offset + 2] * dstA * (1 - alpha)) / outA;
      tempData[offset + 3] = outA * 255;
    };

    const splat = (u, v, r, g, b, alpha) => {
      const cx = u * size;
      const cy = v * size;
      const x0 = Math.max(0, Math.floor(cx - splatRadius));
      const y0 = Math.max(0, Math.floor(cy - splatRadius));
      const x1 = Math.min(size - 1, Math.ceil(cx + splatRadius));
      const y1 = Math.min(size - 1, Math.ceil(cy + splatRadius));
      const radiusSq = splatRadius * splatRadius;
      for (let y = y0; y <= y1; y += 1) {
        for (let x = x0; x <= x1; x += 1) {
          const dx = x + 0.5 - cx;
          const dy = y + 0.5 - cy;
          const distSq = dx * dx + dy * dy;
          if (distSq > radiusSq) continue;
          const edge = clamp(1 - Math.sqrt(distSq) / splatRadius, 0, 1);
          const coverage = clamp(edge * 1.7, 0, 1);
          blendTempPixel((y * size + x) * 4, r, g, b, alpha * coverage);
        }
      }
      minX = Math.min(minX, x0);
      minY = Math.min(minY, y0);
      maxX = Math.max(maxX, x1);
      maxY = Math.max(maxY, y1);
    };

    const localHalfWidth = halfWidth;
    const localHalfHeight = halfHeight;
    for (let sy = minScreenY; sy <= maxScreenY; sy += step) {
      for (let sx = minScreenX; sx <= maxScreenX; sx += step) {
        samples += 1;
        const dx = sx - screenX;
        const dy = sy - screenY;
        const localX = dx * cos + dy * sin;
        const localY = -dx * sin + dy * cos;
        if (Math.abs(localX) > localHalfWidth || Math.abs(localY) > localHalfHeight) continue;
        let u = localX / (localHalfWidth * 2) + 0.5;
        let v = localY / (localHalfHeight * 2) + 0.5;
        if (stamp.flipX) u = 1 - u;
        if (stamp.flipY) v = 1 - v;
        if (u < 0 || u > 1 || v < 0 || v > 1) continue;
        const sample = getSample(u, v);
        if (sample.a < 2) continue;
        const hit = this._castScreen(sx, sy);
        if (!hit?.uv) continue;
        hits += 1;
        splat(hit.uv.x, hit.uv.y, sample.r, sample.g, sample.b, (sample.a / 255) * 0.92);
      }
      if (samples > 0 && samples % 2200 < step) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }

    if (hits < 4 || maxX < 0) {
      this.toasts?.error('没有在模型表面投射到贴花，请扩大尺寸或调整视角');
      return false;
    }

    tempCtx.putImageData(tempImage, 0, 0);
    const ctx = layer.canvas.getContext('2d');
    ctx.save();
    ctx.globalAlpha = clamp(stamp.opacity, 0, 1);
    ctx.globalCompositeOperation = stamp.blend || 'source-over';
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(tempCanvas, 0, 0);
    ctx.restore();
    stack.commitDirectPaint();
    const bbox = { x0: minX - 2, y0: minY - 2, x1: maxX + 2, y1: maxY + 2 };
    const entry = this._makePatchHistoryFromCanvas(
      layer,
      beforeCanvas,
      bbox,
      stamp.historyLabel || '视角贴花',
    );
    this.callbacks.onLayerPainted?.(layer, { history: Boolean(entry) });
    if (entry) this.callbacks.onHistory?.(entry);
    this.callbacks.onLayerIntent?.();
    return true;
  }

  async etchStencil({ image, screenX, screenY, sizePx, stamp = {} }) {
    const stack = this.layerStack;
    const layer = stack?.active;
    if (!stack || !layer) {
      this.toasts?.error('没有可绘制的图层');
      return false;
    }
    if (layer.locked) {
      this.toasts?.error('当前图层已锁定，请先解锁');
      return false;
    }
    if (this.etching) return false;
    this.etching = true;
    try {
      return await this._projectStamp({
        layer,
        image,
        screenX,
        screenY,
        stamp: {
          ...stamp,
          sizePx,
          highQuality: true,
          historyLabel: '笔触刻蚀',
        },
      });
    } finally {
      this.etching = false;
    }
  }

  async stampAt(screenX, screenY) {
    if (this.stamping) return;
    const library = this.getAssetLibrary?.();
    const asset = library?.selected;
    if (!asset) {
      this.toasts?.error('请先在图片素材库中选择一张图片');
      this.callbacks.openAssets?.();
      return;
    }
    const hit = this._castScreen(screenX, screenY);
    if (!hit?.uv) {
      this.toasts?.error('请在模型表面放置贴画');
      return;
    }
    const image = await library.getImage(asset);
    if (!image) {
      this.toasts?.error('图片素材无法读取');
      return;
    }
    if (!this.onPlaceDecal) {
      this.toasts?.error('当前版本未启用贴画');
      return;
    }
    this.stamping = true;
    try {
      await this.onPlaceDecal({
        asset,
        image,
        hit,
        screenX,
        screenY,
        stamp: { ...this.stampSettings },
      });
    } catch (error) {
      console.error('[HANGAR] Decal failed:', error);
      this.toasts?.error(`贴画添加失败：${error.message}`);
    } finally {
      this.stamping = false;
    }
  }

  applyDecalToActiveLayer(result, stamp) {
    const stack = this.layerStack;
    const layer = stack?.active;
    if (!stack || !layer || !result?.written) return false;
    if (layer.locked) {
      this.toasts?.error('当前图层已锁定，请先解锁');
      return false;
    }
    const size = layer.canvas.width;
    const beforeCanvas = makeCanvas(size);
    beforeCanvas.getContext('2d').drawImage(layer.canvas, 0, 0);
    const ctx = layer.canvas.getContext('2d');
    ctx.save();
    ctx.globalAlpha = clamp(stamp.opacity / 100, 0, 1);
    ctx.globalCompositeOperation = stamp.blend || 'source-over';
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(result.canvas, 0, 0);
    ctx.restore();
    stack.commitDirectPaint();
    const entry = this._makePatchHistoryFromCanvas(
      layer,
      beforeCanvas,
      result.bbox,
      stamp.historyLabel || '贴画',
    );
    this.callbacks.onLayerPainted?.(layer, { history: Boolean(entry) });
    if (entry) this.callbacks.onHistory?.(entry);
    this.callbacks.onLayerIntent?.();
    return true;
  }

  _makePatchHistoryFromCanvas(layer, beforeCanvas, bbox, label) {
    const size = layer.canvas.width;
    const x = clamp(Math.floor(bbox.x0) - 3, 0, size - 1);
    const y = clamp(Math.floor(bbox.y0) - 3, 0, size - 1);
    const w = clamp(Math.ceil(bbox.x1 - bbox.x0) + 6, 1, size - x);
    const h = clamp(Math.ceil(bbox.y1 - bbox.y0) + 6, 1, size - y);
    const beforeCtx = beforeCanvas.getContext('2d', { willReadFrequently: true });
    const afterCtx = layer.canvas.getContext('2d', { willReadFrequently: true });
    const before = beforeCtx.getImageData(x, y, w, h);
    const after = afterCtx.getImageData(x, y, w, h);
    return {
      type: 'paint',
      layerId: layer.id,
      x,
      y,
      w,
      h,
      before,
      after,
      label,
      bytes: before.data.byteLength + after.data.byteLength,
    };
  }

  _refreshCursorContent() {
    if (!this.cursor) return;
    const brush = this.brush;
    const tool = this.tool;
    const isEtch = tool === 'stamp' && this.getStampMode?.() === 'etch';
    const size = isEtch
      ? Math.max(1, Number(this.getEtchBrushSize?.()) || 48)
      : Math.max(1, brush?.size || 64);
    this.cursor.style.setProperty('--cursor-size', `${size}px`);
    this.cursor.style.setProperty('--brush-color', tool === 'eraser' ? '#f0ece1' : brush?.color || '#dfd9ca');
    if (this.cursorLabel) this.cursorLabel.textContent = `${Math.round(size)} px`;
    if (this.cursorStampImage) {
      const library = this.getAssetLibrary?.();
      const asset = library?.selected;
      if (tool === 'stamp' && !isEtch && asset?.src) {
        this.cursorStampImage.src = asset.src;
      }
    }
    this.cursor.classList.toggle('is-stamp', tool === 'stamp' && !isEtch);
    this.cursor.classList.toggle('is-etch', isEtch);
  }

  refreshCursorAppearance() {
    this._refreshCursorContent();
    this._updateCursorVisibility();
  }

  _positionCursor(clientX, clientY) {
    if (!this.cursor || !this.stage) return;
    const rect = this.stage.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    this.cursor.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    this.lastClientX = clientX;
    this.lastClientY = clientY;
  }

  _updateCursorVisibility() {
    const shouldShow =
      this.pointerInside &&
      !this.isBusy() &&
      !this.isViewOverride() &&
      this.tool !== 'view' &&
      this.isCursorTool() &&
      Boolean(this.layerStack);
    if (this.cursor) this.cursor.classList.toggle('is-visible', shouldShow);
    this.cursorVisible = shouldShow;
    if (shouldShow) this._refreshCursorContent();
  }

  hideCursor() {
    this.cursor?.classList.remove('is-visible');
    this.cursorVisible = false;
  }

  refreshCursor() {
    if (this.pointerInside) {
      this._positionCursor(this.lastClientX, this.lastClientY);
    }
    this.refreshCursorAppearance();
  }

  destroy() {
    this.canvas.removeEventListener('pointerdown', this._down);
    this.canvas.removeEventListener('pointermove', this._move);
    this.canvas.removeEventListener('pointerup', this._up);
    this.canvas.removeEventListener('pointercancel', this._cancel);
    this.canvas.removeEventListener('pointerleave', this._leave);
    this.canvas.removeEventListener('pointerenter', this._enter);
    window.removeEventListener('blur', this._blur);
    this.tipCache.clear();
  }
}
