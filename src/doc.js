// Documents, layers, history and compositing
let nextId = 1;
export const uid = () => nextId++;

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function cloneCanvas(src) {
  const c = makeCanvas(src.width, src.height);
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}

export const BLEND_MODES = [
  ['source-over', 'Normal'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['overlay', 'Overlay'],
  ['darken', 'Darken'], ['lighten', 'Lighten'], ['color-dodge', 'Color Dodge'], ['color-burn', 'Color Burn'],
  ['hard-light', 'Hard Light'], ['soft-light', 'Soft Light'], ['difference', 'Difference'], ['exclusion', 'Exclusion'],
  ['hue', 'Hue'], ['saturation', 'Saturation'], ['color', 'Color'], ['luminosity', 'Luminosity'],
];

export class Layer {
  constructor(w, h, name) {
    this.id = uid();
    this.name = name || 'Layer';
    this.canvas = makeCanvas(w, h);
    this.visible = true;
    this.opacity = 1;
    this.blend = 'source-over';
    this.locked = false;
    this.text = null; // { value, font, size, color, bold, italic, align, x, y, lineHeight }
    this.version = 0;
  }
  meta() {
    return { id: this.id, name: this.name, canvas: this.canvas, visible: this.visible, opacity: this.opacity,
      blend: this.blend, locked: this.locked, text: this.text ? { ...this.text } : null };
  }
  static fromMeta(m) {
    const l = Object.create(Layer.prototype);
    Object.assign(l, m);
    l.text = m.text ? { ...m.text } : null;
    l.version = 0;
    return l;
  }
  get ctx() { return this.canvas.getContext('2d', { willReadFrequently: false }); }
}

export function renderText(layer, w, h) {
  const t = layer.text;
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = t.color;
  ctx.textBaseline = 'top';
  ctx.textAlign = t.align || 'left';
  ctx.font = textFont(t);
  const lines = String(t.value).split('\n');
  const lh = t.size * (t.lineHeight || 1.2);
  lines.forEach((line, i) => ctx.fillText(line, t.x, t.y + i * lh));
  layer.canvas = c;
}

export function textFont(t) {
  return `${t.italic ? 'italic ' : ''}${t.bold ? '700 ' : '400 '}${t.size}px ${JSON.stringify(t.font || 'Arial')}, sans-serif`;
}

export function textBounds(t) {
  const c = makeCanvas(1, 1).getContext('2d');
  c.font = textFont(t);
  const lines = String(t.value || ' ').split('\n');
  const lh = t.size * (t.lineHeight || 1.2);
  const w = Math.max(...lines.map((l) => c.measureText(l || ' ').width));
  let x = t.x;
  if (t.align === 'center') x -= w / 2;
  else if (t.align === 'right') x -= w;
  return { x, y: t.y, w, h: lh * lines.length };
}

export class Doc {
  constructor(w, h, name, background = '#ffffff') {
    this.id = uid();
    this.width = w;
    this.height = h;
    this.name = name || 'Untitled';
    this.path = null;
    this.layers = [];
    this.activeId = null;
    this.selection = null; // canvas mask (alpha) or null
    this.history = [];
    this.future = [];
    this.dirty = false;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.fitted = false;
    this.compositeCache = null;
    this.version = 0;
    if (background !== null) {
      const bg = new Layer(w, h, 'Background');
      if (background !== 'transparent') {
        const ctx = bg.ctx;
        ctx.fillStyle = background;
        ctx.fillRect(0, 0, w, h);
      }
      this.layers.push(bg);
      this.activeId = bg.id;
    }
  }

  get active() { return this.layers.find((l) => l.id === this.activeId) || this.layers[this.layers.length - 1] || null; }
  get activeIndex() { return this.layers.findIndex((l) => l.id === this.activeId); }

  state() {
    return { width: this.width, height: this.height, layers: this.layers.map((l) => l.meta()), activeId: this.activeId, selection: this.selection };
  }
  restore(s) {
    this.width = s.width;
    this.height = s.height;
    this.layers = s.layers.map((m) => Layer.fromMeta(m));
    this.activeId = s.activeId;
    this.selection = s.selection;
    this.touch();
  }

  /** Call before every change. Keeps the old state for undo. */
  push(label) {
    this.history.push({ label, state: this.state() });
    if (this.history.length > 60) this.history.shift();
    this.future = [];
    this.dirty = true;
  }
  /** Make a layer's pixels safe to edit (copy-on-write). */
  writable(layer) {
    layer.canvas = cloneCanvas(layer.canvas);
    return layer.ctx;
  }
  undo() {
    const h = this.history.pop();
    if (!h) return null;
    this.future.push({ label: h.label, state: this.state() });
    this.restore(h.state);
    this.dirty = true;
    return h.label;
  }
  redo() {
    const f = this.future.pop();
    if (!f) return null;
    this.history.push({ label: f.label, state: this.state() });
    this.restore(f.state);
    this.dirty = true;
    return f.label;
  }
  touch() { this.version++; this.compositeCache = null; }

  addLayer(name, index) {
    const l = new Layer(this.width, this.height, name || `Layer ${this.layers.length}`);
    const at = index === undefined ? this.activeIndex + 1 : index;
    this.layers.splice(at < 0 ? this.layers.length : at, 0, l);
    this.activeId = l.id;
    this.touch();
    return l;
  }

  composite(opts = {}) {
    if (!opts.override && this.compositeCache && this.compositeCache.version === this.version) return this.compositeCache.canvas;
    const c = makeCanvas(this.width, this.height);
    const ctx = c.getContext('2d');
    for (const l of this.layers) {
      if (!l.visible) continue;
      const src = opts.override && opts.override.id === l.id ? opts.override.canvas : l.canvas;
      if (!src) continue;
      ctx.globalAlpha = l.opacity;
      ctx.globalCompositeOperation = l.blend;
      if (opts.override && opts.override.id === l.id && opts.override.draw) opts.override.draw(ctx);
      else ctx.drawImage(src, 0, 0);
      if (opts.override && opts.override.id === l.id && opts.override.after) {
        ctx.globalAlpha = opts.override.afterAlpha ?? l.opacity;
        ctx.globalCompositeOperation = opts.override.afterBlend || l.blend;
        ctx.drawImage(opts.override.after, 0, 0);
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    if (!opts.override) this.compositeCache = { version: this.version, canvas: c };
    return c;
  }

  flatten() {
    return this.composite();
  }
}

// ---------- pixel helpers ----------
export function opaqueBounds(canvas) {
  const { width: w, height: h } = canvas;
  const d = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (d[row + x * 4 + 3] > 0) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

export function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}
