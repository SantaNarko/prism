// All the editing tools
import { makeCanvas, cloneCanvas, opaqueBounds, renderText, textBounds, textFont, hexToRgb, rgbToHex } from './doc.js';
import * as Sel from './selection.js';
import { t } from './i18n.js';
import { FILTERS, blurCanvas } from './filters.js';

/* The app object passed in gives access to: S (state), doc(), refresh(), status(), view helpers */
let A;
export function initTools(app) { A = app; }

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function modeFrom(e, fallback) {
  if (e.shiftKey && e.altKey) return 'intersect';
  if (e.shiftKey) return 'add';
  if (e.altKey) return 'subtract';
  return fallback || 'replace';
}

function applySelection(doc, mask, mode, label) {
  doc.push(label || t('Selection'));
  doc.selection = mask ? Sel.combine(doc.selection, mask, mode, doc.width, doc.height) : null;
  if (doc.selection && Sel.isEmpty(doc.selection)) doc.selection = null;
  A.refresh();
}

function normRect(a, b, square) {
  let w = b.x - a.x, h = b.y - a.y;
  if (square) { const s = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * s; h = Math.sign(h || 1) * s; }
  return { x: Math.min(a.x, a.x + w), y: Math.min(a.y, a.y + h), w: Math.abs(w), h: Math.abs(h) };
}

function needPaintable(doc) {
  const l = doc.active;
  if (!l) return null;
  if (l.locked) { A.toast(t('This layer is locked.')); return null; }
  if (!l.visible) { A.toast(t('This layer is hidden.')); return null; }
  if (l.text) {
    if (!confirm(t('This is a text layer. Turn it into pixels so you can paint on it?'))) return null;
    doc.push(t('Rasterize Text'));
    l.text = null;
    doc.touch();
  }
  return l;
}

// ---------------------------------------------------------------- brush engine
function dab(ctx, x, y, size, hardness, color) {
  const r = Math.max(0.5, size / 2);
  if (hardness >= 0.99 || r < 1.5) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const [cr, cg, cb] = hexToRgb(color);
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, `rgba(${cr},${cg},${cb},1)`);
  g.addColorStop(Math.max(0.01, hardness), `rgba(${cr},${cg},${cb},1)`);
  g.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

class StrokeTool {
  constructor(id, icon, key, name) { Object.assign(this, { id, icon, key, name }); this.cursor = 'none'; this.brushCursor = true; }
  get opts() { return A.S.brush; }
  down(p, e) {
    const doc = A.doc();
    const layer = needPaintable(doc);
    if (!layer) return false;
    this.layer = layer;
    this.buf = makeCanvas(doc.width, doc.height);
    this.bctx = this.buf.getContext('2d');
    this.last = p;
    this.started(p, e);
    if (e.shiftKey && this.lastEnd && this.lastEndLayer === layer.id) this.line(this.lastEnd, p);
    else this.stamp(p);
    this.temp = null;
    this.update();
    return true;
  }
  started() {}
  color() { return A.S.fg; }
  stamp(p) { dab(this.bctx, p.x, p.y, this.opts.size, this.opts.hardness, this.color()); }
  line(a, b) {
    const spacing = Math.max(0.5, this.opts.size * 0.12);
    const d = dist(a, b);
    const n = Math.ceil(d / spacing);
    for (let i = 1; i <= n; i++) this.stamp({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n });
  }
  move(p) {
    if (!this.buf) return;
    this.line(this.last, p);
    this.last = p;
    this.update();
  }
  strokeCanvas() {
    const doc = A.doc();
    if (!doc.selection) return this.buf;
    return Sel.clipToMask(cloneCanvas(this.buf), doc.selection);
  }
  apply(target) {
    const ctx = target.getContext('2d');
    ctx.save();
    ctx.globalAlpha = this.opts.opacity;
    ctx.globalCompositeOperation = this.op();
    ctx.drawImage(this.strokeCanvas(), 0, 0);
    ctx.restore();
  }
  op() { return 'source-over'; }
  update() {
    const tmp = cloneCanvas(this.layer.canvas);
    this.apply(tmp);
    this.temp = tmp;
    A.requestRender();
  }
  preview() { return this.buf && this.temp ? { id: this.layer.id, canvas: this.temp } : null; }
  up() {
    if (!this.buf) return;
    const doc = A.doc();
    doc.push(this.name);
    doc.writable(this.layer);
    this.apply(this.layer.canvas);
    this.lastEnd = this.last;
    this.lastEndLayer = this.layer.id;
    this.buf = null;
    this.temp = null;
    doc.touch();
    A.refresh();
  }
  cancel() { this.buf = null; this.temp = null; A.requestRender(); }
}

class BrushTool extends StrokeTool {
  constructor() { super('brush', 'brush', 'b', 'Brush'); }
  options() { return ['size', 'hardness', 'opacity']; }
}

class PencilTool extends StrokeTool {
  constructor() { super('pencil', 'pencil', 'n', 'Pencil'); }
  options() { return ['size', 'opacity']; }
  stamp(p) {
    const s = Math.max(1, Math.round(this.opts.size));
    this.bctx.fillStyle = this.color();
    this.bctx.fillRect(Math.round(p.x - s / 2), Math.round(p.y - s / 2), s, s);
  }
}

class EraserTool extends StrokeTool {
  constructor() { super('eraser', 'eraser', 'e', 'Eraser'); }
  options() { return ['size', 'hardness', 'opacity']; }
  color() { return '#000000'; }
  op() { return 'destination-out'; }
}

class CloneTool extends StrokeTool {
  constructor() { super('clone', 'stamp', 's', 'Clone Stamp'); this.source = null; }
  options() { return ['size', 'hardness', 'opacity', 'cloneHint']; }
  down(p, e) {
    if (e.altKey) { this.source = p; this.offset = null; A.toast(t('Clone source set. Now paint where you want the copy.')); return false; }
    if (!this.source) { A.toast(t('Alt-click first to choose where to copy from.')); return false; }
    return super.down(p, e);
  }
  started(p) {
    if (!this.offset || !this.aligned) this.offset = { x: this.source.x - p.x, y: this.source.y - p.y };
    this.aligned = true;
    this.srcCanvas = cloneCanvas(this.layer.canvas);
  }
  color() { return '#ffffff'; }
  apply(target) {
    const mask = this.strokeCanvas();
    const piece = makeCanvas(mask.width, mask.height);
    const pc = piece.getContext('2d');
    pc.drawImage(this.srcCanvas, -this.offset.x, -this.offset.y);
    pc.globalCompositeOperation = 'destination-in';
    pc.drawImage(mask, 0, 0);
    const ctx = target.getContext('2d');
    ctx.save();
    ctx.globalAlpha = this.opts.opacity;
    ctx.drawImage(piece, 0, 0);
    ctx.restore();
  }
  overlay(ctx, v) {
    if (!this.source) return;
    const pt = this.buf && this.offset ? { x: this.last.x + this.offset.x, y: this.last.y + this.offset.y }
      : (this.hoverP && this.offset ? { x: this.hoverP.x + this.offset.x, y: this.hoverP.y + this.offset.y } : this.source);
    const s = v.toScreen(pt);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(s.x - 7, s.y); ctx.lineTo(s.x + 7, s.y); ctx.moveTo(s.x, s.y - 7); ctx.lineTo(s.x, s.y + 7);
    ctx.stroke();
  }
  hover(p) { this.hoverP = p; }
}


// Retouch brushes: paint an effect (blur, sharpen, lighter, darker, less colour) where you brush.
function canvasFilter(src, f) {
  const c = makeCanvas(src.width, src.height), x = c.getContext('2d');
  x.filter = f; x.drawImage(src, 0, 0);
  return c;
}
class RetouchTool extends StrokeTool {
  constructor(id, icon, key, name, effect) { super(id, icon, key, name); this.effect = effect; }
  options() { return ['size', 'hardness', 'strength']; }
  get opts() { return { ...A.S.brush, opacity: A.S.retouchStrength }; }
  color() { return '#ffffff'; }
  started() { this.srcCanvas = this.effect(this.layer.canvas); }
  apply(target) {
    const mask = this.strokeCanvas();
    const piece = makeCanvas(mask.width, mask.height), pc = piece.getContext('2d');
    pc.drawImage(this.srcCanvas, 0, 0);
    pc.globalCompositeOperation = 'destination-in';
    pc.drawImage(mask, 0, 0);
    const ctx = target.getContext('2d');
    ctx.save(); ctx.globalAlpha = this.opts.opacity; ctx.drawImage(piece, 0, 0); ctx.restore();
  }
}
const sharpenFx = FILTERS.find((f) => f.id === 'sharpen');

// ---------------------------------------------------------------- selection tools
class MarqueeTool {
  constructor(shape) {
    this.shape = shape;
    this.id = shape === 'rect' ? 'marquee' : 'ellipse';
    this.icon = shape === 'rect' ? 'square-dashed' : 'circle-dashed';
    this.key = 'm';
    this.name = shape === 'rect' ? 'Rectangular Marquee' : 'Elliptical Marquee';
    this.cursor = 'crosshair';
  }
  options() { return ['selMode', 'feather']; }
  down(p, e) { this.a = p; this.b = p; this.mode = modeFrom(e, A.S.selMode); this.startShift = e.shiftKey; return true; }
  move(p, e) { this.b = p; this.square = e.shiftKey && !this.startShift; A.requestRender(); }
  rect() { return normRect(this.a, this.b, this.square); }
  up() {
    const doc = A.doc();
    const r = this.rect();
    this.a = null;
    if (r.w < 1 || r.h < 1) { if (this.mode === 'replace' && doc.selection) applySelection(doc, null, 'replace', t('Deselect')); else A.requestRender(); return; }
    const f = A.S.feather;
    const m = this.shape === 'rect' ? Sel.rectMask(doc.width, doc.height, r, f) : Sel.ellipseMask(doc.width, doc.height, r, f);
    applySelection(doc, m, this.mode);
  }
  overlay(ctx, v) {
    if (!this.a) return;
    const r = this.rect();
    const a = v.toScreen({ x: r.x, y: r.y });
    const w = r.w * v.zoom, h = r.h * v.zoom;
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = '#000'; ctx.lineWidth = 1;
    const draw = () => { ctx.beginPath(); if (this.shape === 'rect') ctx.rect(a.x + 0.5, a.y + 0.5, w, h); else ctx.ellipse(a.x + w / 2, a.y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); ctx.stroke(); };
    draw();
    ctx.strokeStyle = '#fff'; ctx.lineDashOffset = 4; draw();
    ctx.restore();
    A.status(`${Math.round(r.w)} × ${Math.round(r.h)} px`);
  }
  cancel() { this.a = null; A.requestRender(); }
}

class LassoTool {
  constructor() { Object.assign(this, { id: 'lasso', icon: 'lasso', key: 'l', name: 'Lasso', cursor: 'crosshair' }); }
  options() { return ['selMode', 'feather']; }
  down(p, e) { this.pts = [p]; this.mode = modeFrom(e, A.S.selMode); return true; }
  move(p) { if (this.pts && dist(p, this.pts[this.pts.length - 1]) > 0.7) { this.pts.push(p); A.requestRender(); } }
  up() {
    const doc = A.doc();
    const pts = this.pts;
    this.pts = null;
    if (!pts || pts.length < 3) { if (this.mode === 'replace' && doc.selection) applySelection(doc, null, 'replace', t('Deselect')); return; }
    applySelection(doc, Sel.polyMask(doc.width, doc.height, pts, A.S.feather), this.mode);
  }
  overlay(ctx, v) {
    if (!this.pts) return;
    ctx.save();
    ctx.beginPath();
    this.pts.forEach((p, i) => { const s = v.toScreen(p); i ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y); });
    ctx.setLineDash([4, 4]); ctx.strokeStyle = '#000'; ctx.stroke();
    ctx.lineDashOffset = 4; ctx.strokeStyle = '#fff'; ctx.stroke();
    ctx.restore();
  }
  cancel() { this.pts = null; A.requestRender(); }
}

class WandTool {
  constructor() { Object.assign(this, { id: 'wand', icon: 'wand-sparkles', key: 'w', name: 'Magic Wand', cursor: 'crosshair' }); }
  options() { return ['selMode', 'tolerance', 'contiguous', 'sampleAll'] ; }
  down(p, e) {
    const doc = A.doc();
    const src = A.S.sampleAll ? doc.composite() : (doc.active ? doc.active.canvas : null);
    if (!src) return false;
    const m = Sel.regionMask(src, p.x, p.y, A.S.tolerance, A.S.contiguous, doc.width, doc.height);
    if (m) applySelection(doc, m, modeFrom(e, A.S.selMode), t('Magic Wand'));
    return false;
  }
}

// ---------------------------------------------------------------- move
class MoveTool {
  constructor() { Object.assign(this, { id: 'move', icon: 'move', key: 'v', name: 'Move', cursor: 'move' }); }
  options() { return ['autoSelect']; }
  down(p, e) {
    const doc = A.doc();
    if (A.S.autoSelect || e.ctrlKey || e.metaKey) {
      const hit = A.layerAt(p);
      if (hit) { doc.activeId = hit.id; A.refresh(); }
    }
    const l = doc.active;
    if (!l) return false;
    if (l.locked) { A.toast(t('This layer is locked.')); return false; }
    this.layer = l;
    this.start = p;
    this.dx = 0; this.dy = 0;
    this.float = null;
    if (doc.selection && !l.text) {
      // move only the selected pixels
      this.float = Sel.clipToMask(cloneCanvas(l.canvas), doc.selection);
      this.base = cloneCanvas(l.canvas);
      const bc = this.base.getContext('2d');
      bc.globalCompositeOperation = 'destination-out';
      bc.drawImage(doc.selection, 0, 0);
      if (e.altKey) this.base = cloneCanvas(l.canvas); // alt = copy
    }
    return true;
  }
  move(p, e) {
    if (!this.layer) return;
    this.dx = Math.round(p.x - this.start.x);
    this.dy = Math.round(p.y - this.start.y);
    if (e.shiftKey) { if (Math.abs(this.dx) > Math.abs(this.dy)) this.dy = 0; else this.dx = 0; }
    A.requestRender();
    A.status(`Δ ${this.dx}, ${this.dy}`);
  }
  preview() {
    if (!this.layer || (!this.dx && !this.dy)) return null;
    const c = makeCanvas(this.layer.canvas.width, this.layer.canvas.height);
    const ctx = c.getContext('2d');
    if (this.float) { ctx.drawImage(this.base, 0, 0); ctx.drawImage(this.float, this.dx, this.dy); }
    else ctx.drawImage(this.layer.canvas, this.dx, this.dy);
    return { id: this.layer.id, canvas: c };
  }
  overlay(ctx, v) {
    const doc = A.doc();
    if (this.layer && doc.selection && (this.dx || this.dy)) {
      // show the selection moving with the pixels
      ctx.save();
      ctx.translate(this.dx * v.zoom, this.dy * v.zoom);
      A.drawAnts(ctx, doc.selection);
      ctx.restore();
    }
  }
  hidesSelection() { return !!(this.layer && A.doc().selection && (this.dx || this.dy)); }
  up() {
    const l = this.layer;
    this.layer = null;
    if (!l || (!this.dx && !this.dy)) { A.requestRender(); return; }
    shiftLayer(A.doc(), l, this.dx, this.dy, this.float, this.base);
  }
  key(e) {
    const step = e.shiftKey ? 10 : 1;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return false;
    const doc = A.doc();
    const l = doc.active;
    if (!l || l.locked) return true;
    let float = null, base = null;
    if (doc.selection && !l.text) {
      float = Sel.clipToMask(cloneCanvas(l.canvas), doc.selection);
      base = cloneCanvas(l.canvas);
      const bc = base.getContext('2d');
      bc.globalCompositeOperation = 'destination-out';
      bc.drawImage(doc.selection, 0, 0);
    }
    shiftLayer(doc, l, d[0], d[1], float, base);
    return true;
  }
  cancel() { this.layer = null; A.requestRender(); }
}

export function shiftLayer(doc, l, dx, dy, float, base) {
  doc.push(t('Move'));
  if (l.text) {
    l.text.x += dx; l.text.y += dy;
    renderText(l, doc.width, doc.height);
  } else {
    const c = makeCanvas(doc.width, doc.height);
    const ctx = c.getContext('2d');
    if (float) { ctx.drawImage(base, 0, 0); ctx.drawImage(float, dx, dy); }
    else ctx.drawImage(l.canvas, dx, dy);
    l.canvas = c;
  }
  if (float && doc.selection) {
    const m = makeCanvas(doc.width, doc.height);
    m.getContext('2d').drawImage(doc.selection, dx, dy);
    doc.selection = Sel.isEmpty(m) ? null : m;
  }
  doc.touch();
  A.refresh();
}

// ---------------------------------------------------------------- fill and gradient
class BucketTool {
  constructor() { Object.assign(this, { id: 'bucket', icon: 'paint-bucket', key: 'g', name: 'Paint Bucket', cursor: 'crosshair' }); }
  options() { return ['tolerance', 'contiguous', 'sampleAll', 'opacity'] ; }
  down(p) {
    const doc = A.doc();
    const l = needPaintable(doc);
    if (!l) return false;
    const src = A.S.sampleAll ? doc.composite() : l.canvas;
    let m = Sel.regionMask(src, p.x, p.y, A.S.tolerance, A.S.contiguous, doc.width, doc.height);
    if (!m) return false;
    if (doc.selection) {
      const mc = m.getContext('2d');
      mc.globalCompositeOperation = 'destination-in';
      mc.drawImage(doc.selection, 0, 0);
    }
    const fill = makeCanvas(doc.width, doc.height);
    const fc = fill.getContext('2d');
    fc.fillStyle = A.S.fg;
    fc.fillRect(0, 0, doc.width, doc.height);
    fc.globalCompositeOperation = 'destination-in';
    fc.drawImage(m, 0, 0);
    doc.push(t('Paint Bucket'));
    const ctx = doc.writable(l);
    ctx.globalAlpha = A.S.brush.opacity;
    ctx.drawImage(fill, 0, 0);
    ctx.globalAlpha = 1;
    doc.touch();
    A.refresh();
    return false;
  }
}

class GradientTool {
  constructor() { Object.assign(this, { id: 'gradient', icon: 'blend', key: 'g', name: 'Gradient', cursor: 'crosshair' }); }
  options() { return ['gradientType', 'opacity'] ; }
  down(p) {
    const doc = A.doc();
    this.layer = needPaintable(doc);
    if (!this.layer) return false;
    this.a = p; this.b = p;
    return true;
  }
  move(p, e) {
    if (!this.a) return;
    this.b = p;
    if (e.shiftKey) {
      const ang = Math.round(Math.atan2(p.y - this.a.y, p.x - this.a.x) / (Math.PI / 4)) * (Math.PI / 4);
      const d = dist(this.a, p);
      this.b = { x: this.a.x + Math.cos(ang) * d, y: this.a.y + Math.sin(ang) * d };
    }
    this.temp = cloneCanvas(this.layer.canvas);
    this.paint(this.temp);
    A.requestRender();
  }
  gradientCanvas() {
    const doc = A.doc();
    const c = makeCanvas(doc.width, doc.height);
    const ctx = c.getContext('2d');
    let g;
    if (A.S.gradientType === 'radial') g = ctx.createRadialGradient(this.a.x, this.a.y, 0, this.a.x, this.a.y, Math.max(1, dist(this.a, this.b)));
    else g = ctx.createLinearGradient(this.a.x, this.a.y, this.b.x, this.b.y);
    g.addColorStop(0, A.S.fg);
    g.addColorStop(1, A.S.gradientToTransparent ? A.S.fg + '00' : A.S.bg);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, doc.width, doc.height);
    if (doc.selection) Sel.clipToMask(c, doc.selection);
    return c;
  }
  paint(target) {
    const ctx = target.getContext('2d');
    ctx.save();
    ctx.globalAlpha = A.S.brush.opacity;
    ctx.drawImage(this.gradientCanvas(), 0, 0);
    ctx.restore();
  }
  preview() { return this.a && this.temp ? { id: this.layer.id, canvas: this.temp } : null; }
  overlay(ctx, v) {
    if (!this.a) return;
    const a = v.toScreen(this.a), b = v.toScreen(this.b);
    ctx.save();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.shadowColor = '#000'; ctx.shadowBlur = 3;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.restore();
  }
  up() {
    if (!this.a) return;
    const doc = A.doc();
    if (dist(this.a, this.b) >= 1) {
      doc.push(t('Gradient'));
      doc.writable(this.layer);
      this.paint(this.layer.canvas);
      doc.touch();
    }
    this.a = null; this.temp = null;
    A.refresh();
  }
  cancel() { this.a = null; this.temp = null; A.requestRender(); }
}

// ---------------------------------------------------------------- shapes
class ShapeTool {
  constructor() { Object.assign(this, { id: 'shape', icon: 'shapes', key: 'u', name: 'Shape', cursor: 'crosshair' }); }
  options() { return ['shapeType', 'shapeFill', 'strokeWidth'] ; }
  down(p) { this.a = p; this.b = p; return true; }
  move(p, e) { this.b = p; this.constrain = e.shiftKey; A.requestRender(); }
  draw(ctx, a, b, scale = 1) {
    const S = A.S;
    const type = S.shapeType;
    const r = normRect(a, b, this.constrain && type !== 'line');
    ctx.save();
    ctx.lineWidth = Math.max(1, S.strokeWidth) * scale;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.fillStyle = S.fg;
    ctx.strokeStyle = S.shapeFill === 'stroke' ? S.fg : S.bg;
    ctx.beginPath();
    if (type === 'rect') ctx.rect(r.x, r.y, r.w, r.h);
    else if (type === 'rounded') ctx.roundRect(r.x, r.y, r.w, r.h, Math.min(r.w, r.h) * 0.18);
    else if (type === 'ellipse') ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2);
    else if (type === 'triangle') { ctx.moveTo(r.x + r.w / 2, r.y); ctx.lineTo(r.x + r.w, r.y + r.h); ctx.lineTo(r.x, r.y + r.h); ctx.closePath(); }
    else if (type === 'star') {
      const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
      for (let i = 0; i < 10; i++) {
        const ang = -Math.PI / 2 + (i * Math.PI) / 5;
        const rr = i % 2 ? 0.4 : 1;
        const x = cx + Math.cos(ang) * (r.w / 2) * rr, y = cy + Math.sin(ang) * (r.h / 2) * rr;
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.closePath();
    } else if (type === 'line') {
      let bb = b;
      if (this.constrain) {
        const ang = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 4)) * (Math.PI / 4);
        const d = dist(a, b);
        bb = { x: a.x + Math.cos(ang) * d, y: a.y + Math.sin(ang) * d };
      }
      ctx.moveTo(a.x, a.y); ctx.lineTo(bb.x, bb.y);
      ctx.strokeStyle = S.fg;
      ctx.stroke();
      ctx.restore();
      return;
    }
    if (S.shapeFill !== 'stroke') ctx.fill();
    if (S.shapeFill !== 'fill') ctx.stroke();
    ctx.restore();
  }
  overlay(ctx, v) {
    if (!this.a) return;
    ctx.save();
    ctx.translate(v.panX, v.panY);
    ctx.scale(v.zoom, v.zoom);
    ctx.globalAlpha = 0.85;
    this.draw(ctx, this.a, this.b);
    ctx.restore();
  }
  up() {
    if (!this.a) return;
    const a = this.a, b = this.b;
    this.a = null;
    if (dist(a, b) < 2) { A.requestRender(); return; }
    const doc = A.doc();
    doc.push(t('Shape'));
    const l = doc.addLayer(t('Shape') + ' ' + doc.layers.length);
    this.draw(l.ctx, a, b);
    if (doc.selection) Sel.clipToMask(l.canvas, doc.selection);
    doc.touch();
    A.refresh();
  }
  cancel() { this.a = null; A.requestRender(); }
}

// ---------------------------------------------------------------- text
export const FONTS = ['Arial', 'Helvetica', 'Segoe UI', 'Roboto', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Georgia', 'Times New Roman',
  'Garamond', 'Courier New', 'Consolas', 'Impact', 'Comic Sans MS', 'Brush Script MT', 'Palatino Linotype', 'Lucida Console'];

class TextTool {
  constructor() { Object.assign(this, { id: 'text', icon: 'type', key: 't', name: 'Text', cursor: 'text' }); }
  options() { return ['font', 'fontSize', 'bold', 'italic', 'align'] ; }
  down(p) {
    if (this.editing) { this.commit(); return false; }
    const doc = A.doc();
    const hit = doc.layers.slice().reverse().find((l) => l.text && l.visible && inside(textBounds(l.text), p));
    if (hit) { doc.activeId = hit.id; this.edit(hit, false); return false; }
    const S = A.S;
    doc.push(t('Text'));
    const l = doc.addLayer(t('Text'));
    l.text = { value: '', font: S.font, size: S.fontSize, color: S.fg, bold: S.bold, italic: S.italic, align: S.align, x: Math.round(p.x), y: Math.round(p.y - S.fontSize * 0.1), lineHeight: 1.2 };
    renderText(l, doc.width, doc.height);
    this.edit(l, true);
    return false;
  }
  edit(layer, isNew) {
    const doc = A.doc();
    if (!isNew) doc.push(t('Edit Text'));
    this.editing = layer;
    this.isNew = isNew;
    const ta = document.createElement('textarea');
    ta.className = 'text-editor';
    ta.value = layer.text.value;
    ta.spellcheck = false;
    A.stageEl.appendChild(ta);
    this.ta = ta;
    const sync = () => {
      layer.text.value = ta.value;
      renderText(layer, doc.width, doc.height);
      doc.touch();
      this.place();
      A.requestRender();
    };
    ta.addEventListener('input', sync);
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); this.commit(); }
    });
    this.place();
    setTimeout(() => { ta.focus(); ta.select(); }, 0);
    A.refresh();
  }
  place() {
    if (!this.ta || !this.editing) return;
    const v = A.view;
    const tx = this.editing.text;
    const b = textBounds(tx);
    const s = v.toScreen({ x: b.x, y: b.y });
    Object.assign(this.ta.style, {
      left: s.x - 4 + 'px', top: s.y - 4 + 'px',
      width: Math.max(80, b.w * v.zoom + 30) + 'px', height: Math.max(tx.size * v.zoom * 1.3, b.h * v.zoom) + 8 + 'px',
      font: textFont({ ...tx, size: tx.size * v.zoom }), lineHeight: tx.lineHeight,
      textAlign: tx.align, color: 'transparent', caretColor: tx.color === '#ffffff' ? '#000' : tx.color,
    });
  }
  // called when options change while editing
  restyle() {
    if (!this.editing) return;
    const S = A.S, tx = this.editing.text;
    Object.assign(tx, { font: S.font, size: S.fontSize, color: S.fg, bold: S.bold, italic: S.italic, align: S.align });
    renderText(this.editing, A.doc().width, A.doc().height);
    A.doc().touch();
    this.place();
    A.requestRender();
  }
  commit() {
    if (!this.editing) return;
    const doc = A.doc();
    const l = this.editing;
    this.editing = null;
    if (this.ta) { this.ta.remove(); this.ta = null; }
    if (!l.text.value.trim()) {
      doc.layers = doc.layers.filter((x) => x !== l);
      doc.activeId = (doc.layers[doc.layers.length - 1] || {}).id;
      if (this.isNew) doc.history.pop();
    } else {
      l.name = l.text.value.split('\n')[0].slice(0, 30);
    }
    doc.touch();
    A.refresh();
  }
  overlay(ctx, v) {
    if (!this.editing) return;
    const b = textBounds(this.editing.text);
    const s = v.toScreen({ x: b.x, y: b.y });
    ctx.save();
    ctx.strokeStyle = '#4d9fff';
    ctx.setLineDash([3, 3]);
    ctx.strokeRect(s.x - 3, s.y - 3, b.w * v.zoom + 6, b.h * v.zoom + 6);
    ctx.restore();
  }
  viewChanged() { this.place(); }
  cancel() { this.commit(); }
  deactivate() { this.commit(); }
}
const inside = (r, p) => p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h;

// ---------------------------------------------------------------- crop
class CropTool {
  constructor() { Object.assign(this, { id: 'crop', icon: 'crop', key: 'c', name: 'Crop', cursor: 'crosshair' }); }
  options() { return ['cropApply'] ; }
  activate() { const d = A.doc(); this.r = d ? { x: 0, y: 0, w: d.width, h: d.height } : null; this.moved = false; }
  handleAt(p) {
    if (!this.r) return null;
    const v = A.view, r = this.r, tol = 8 / v.zoom;
    const xs = { l: r.x, r: r.x + r.w, c: r.x + r.w / 2 }, ys = { t: r.y, b: r.y + r.h, c: r.y + r.h / 2 };
    for (const hx of ['l', 'c', 'r']) for (const hy of ['t', 'c', 'b']) {
      if (hx === 'c' && hy === 'c') continue;
      if (Math.abs(p.x - xs[hx]) < tol && Math.abs(p.y - ys[hy]) < tol) return hx + hy;
    }
    if (inside(r, p)) return 'move';
    return null;
  }
  down(p) {
    this.h = this.handleAt(p);
    this.start = p;
    this.r0 = { ...this.r };
    if (!this.h) { this.h = 'new'; this.r = { x: p.x, y: p.y, w: 0, h: 0 }; }
    return true;
  }
  move(p, e) {
    const r0 = this.r0, dx = p.x - this.start.x, dy = p.y - this.start.y;
    let { x, y, w, h } = r0;
    if (this.h === 'new') { this.r = normRect(this.start, p, e.shiftKey); }
    else if (this.h === 'move') { this.r = { x: x + dx, y: y + dy, w, h }; }
    else {
      const hx = this.h[0], hy = this.h[1];
      if (hx === 'l') { x += dx; w -= dx; } if (hx === 'r') w += dx;
      if (hy === 't') { y += dy; h -= dy; } if (hy === 'b') h += dy;
      if (w < 0) { x += w; w = -w; } if (h < 0) { y += h; h = -h; }
      this.r = { x, y, w, h };
    }
    this.moved = true;
    A.requestRender();
  }
  up() { A.requestRender(); }
  hover(p) {
    const h = this.handleAt(p);
    const map = { lt: 'nwse-resize', rb: 'nwse-resize', rt: 'nesw-resize', lb: 'nesw-resize', lc: 'ew-resize', rc: 'ew-resize', ct: 'ns-resize', cb: 'ns-resize', move: 'move' };
    A.setCursor(map[h] || 'crosshair');
  }
  overlay(ctx, v) {
    if (!this.r) return;
    const doc = A.doc();
    const a = v.toScreen({ x: this.r.x, y: this.r.y });
    const w = this.r.w * v.zoom, h = this.r.h * v.zoom;
    const d0 = v.toScreen({ x: 0, y: 0 });
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.beginPath();
    ctx.rect(d0.x, d0.y, doc.width * v.zoom, doc.height * v.zoom);
    ctx.rect(a.x, a.y, w, h);
    ctx.fill('evenodd');
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1;
    ctx.strokeRect(a.x + 0.5, a.y + 0.5, w, h);
    ctx.globalAlpha = 0.5;
    for (let i = 1; i < 3; i++) {
      ctx.beginPath();
      ctx.moveTo(a.x + (w * i) / 3, a.y); ctx.lineTo(a.x + (w * i) / 3, a.y + h);
      ctx.moveTo(a.x, a.y + (h * i) / 3); ctx.lineTo(a.x + w, a.y + (h * i) / 3);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#fff';
    for (const fx of [0, 0.5, 1]) for (const fy of [0, 0.5, 1]) {
      if (fx === 0.5 && fy === 0.5) continue;
      ctx.fillRect(a.x + w * fx - 4, a.y + h * fy - 4, 8, 8);
    }
    ctx.restore();
    A.status(`${Math.round(this.r.w)} × ${Math.round(this.r.h)} px · ${t('Enter to crop')}`);
  }
  key(e) {
    if (e.key === 'Enter') { this.apply(); return true; }
    if (e.key === 'Escape') { this.activate(); A.requestRender(); return true; }
    return false;
  }
  dblclick() { this.apply(); }
  apply() {
    const r = this.r;
    if (!r || r.w < 1 || r.h < 1) return;
    A.cropTo({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) });
    this.activate();
  }
}

// ---------------------------------------------------------------- eyedropper, hand, zoom
class EyedropperTool {
  constructor() { Object.assign(this, { id: 'eyedropper', icon: 'pipette', key: 'i', name: 'Eyedropper', cursor: 'crosshair' }); }
  options() { return ['sampleAll']; }
  pick(p, e) {
    const doc = A.doc();
    const src = A.S.sampleAll ? doc.composite() : (doc.active ? doc.active.canvas : doc.composite());
    const x = Math.floor(p.x), y = Math.floor(p.y);
    if (x < 0 || y < 0 || x >= doc.width || y >= doc.height) return;
    const d = src.getContext('2d').getImageData(x, y, 1, 1).data;
    if (d[3] === 0) return;
    const hex = rgbToHex(d[0], d[1], d[2]);
    A.setColor(e.altKey ? 'bg' : 'fg', hex);
  }
  down(p, e) { this.on = true; this.pick(p, e); return true; }
  move(p, e) { if (this.on) this.pick(p, e); }
  up() { this.on = false; }
}

class HandTool {
  constructor() { Object.assign(this, { id: 'hand', icon: 'hand', key: 'h', name: 'Hand', cursor: 'grab' }); }
  options() { return ['fit']; }
  down(p, e) { this.s = { x: e.clientX, y: e.clientY, px: A.view.panX, py: A.view.panY }; A.setCursor('grabbing'); return true; }
  move(p, e) { if (!this.s) return; A.view.setPan(this.s.px + e.clientX - this.s.x, this.s.py + e.clientY - this.s.y); }
  up() { this.s = null; A.setCursor('grab'); }
}

class ZoomTool {
  constructor() { Object.assign(this, { id: 'zoom', icon: 'zoom-in', key: 'z', name: 'Zoom', cursor: 'zoom-in' }); }
  options() { return ['fit']; }
  down(p, e) { A.view.zoomAt(e.altKey ? 1 / 1.5 : 1.5, e.offsetX, e.offsetY); return false; }
}

// ---------------------------------------------------------------- free transform
export class TransformMode {
  constructor() { Object.assign(this, { id: 'transform', icon: 'scale-3d', name: 'Free Transform', cursor: 'default', key: null }); }
  options() { return ['transformApply']; }
  begin() {
    const doc = A.doc();
    const l = doc.active;
    if (!l || l.locked) { A.toast(t('Choose an unlocked layer first.')); return false; }
    if (l.text) { doc.push(t('Rasterize Text')); l.text = null; }
    let src, base;
    if (doc.selection) {
      src = Sel.clipToMask(cloneCanvas(l.canvas), doc.selection);
      base = cloneCanvas(l.canvas);
      const bc = base.getContext('2d');
      bc.globalCompositeOperation = 'destination-out';
      bc.drawImage(doc.selection, 0, 0);
    } else {
      src = l.canvas;
      base = null;
    }
    const b = opaqueBounds(src);
    if (!b) { A.toast(t('There is nothing to transform on this layer.')); return false; }
    const piece = makeCanvas(b.w, b.h);
    piece.getContext('2d').drawImage(src, -b.x, -b.y);
    this.layer = l;
    this.piece = piece;
    this.base = base;
    this.T = { cx: b.x + b.w / 2, cy: b.y + b.h / 2, w: b.w, h: b.h, rot: 0 };
    this.T0 = { ...this.T };
    return true;
  }
  render(ctx) {
    const T = this.T;
    if (this.base) ctx.drawImage(this.base, 0, 0);
    ctx.save();
    ctx.translate(T.cx, T.cy);
    ctx.rotate(T.rot);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.piece, -T.w / 2, -T.h / 2, T.w, T.h);
    ctx.restore();
  }
  preview() {
    if (!this.layer) return null;
    const doc = A.doc();
    const c = makeCanvas(doc.width, doc.height);
    this.render(c.getContext('2d'));
    return { id: this.layer.id, canvas: c };
  }
  corners() {
    const T = this.T, c = Math.cos(T.rot), s = Math.sin(T.rot);
    const pts = { lt: [-1, -1], ct: [0, -1], rt: [1, -1], rc: [1, 0], rb: [1, 1], cb: [0, 1], lb: [-1, 1], lc: [-1, 0] };
    const out = {};
    for (const k in pts) {
      const lx = (pts[k][0] * T.w) / 2, ly = (pts[k][1] * T.h) / 2;
      out[k] = { x: T.cx + lx * c - ly * s, y: T.cy + lx * s + ly * c };
    }
    return out;
  }
  local(p) {
    const T = this.T, c = Math.cos(-T.rot), s = Math.sin(-T.rot);
    const dx = p.x - T.cx, dy = p.y - T.cy;
    return { x: dx * c - dy * s, y: dx * s + dy * c };
  }
  hit(p) {
    const v = A.view;
    const tol = 9 / v.zoom;
    const cs = this.corners();
    for (const k in cs) if (dist(cs[k], p) < tol) return k;
    const l = this.local(p);
    if (Math.abs(l.x) <= this.T.w / 2 && Math.abs(l.y) <= this.T.h / 2) return 'move';
    return 'rotate';
  }
  hover(p) {
    const h = this.hit(p);
    A.setCursor(h === 'move' ? 'move' : h === 'rotate' ? 'alias' : ['lc', 'rc'].includes(h) ? 'ew-resize' : ['ct', 'cb'].includes(h) ? 'ns-resize' : ['lt', 'rb'].includes(h) ? 'nwse-resize' : 'nesw-resize');
  }
  down(p) { this.h = this.hit(p); this.start = p; this.Ts = { ...this.T }; this.startLocal = this.local(p); return true; }
  move(p, e) {
    if (!this.h) return;
    const Ts = this.Ts;
    if (this.h === 'move') { this.T = { ...Ts, cx: Ts.cx + p.x - this.start.x, cy: Ts.cy + p.y - this.start.y }; }
    else if (this.h === 'rotate') {
      const a0 = Math.atan2(this.start.y - Ts.cy, this.start.x - Ts.cx);
      const a1 = Math.atan2(p.y - Ts.cy, p.x - Ts.cx);
      let rot = Ts.rot + a1 - a0;
      if (e.shiftKey) rot = Math.round(rot / (Math.PI / 12)) * (Math.PI / 12);
      this.T = { ...Ts, rot };
    } else {
      // scale in the box's own frame, keeping the opposite side fixed
      this.T = { ...Ts };
      const c = Math.cos(Ts.rot), s = Math.sin(Ts.rot);
      const dx = p.x - Ts.cx, dy = p.y - Ts.cy;
      const lx = dx * c + dy * s, ly = -dx * s + dy * c;
      const hx = this.h[0], hy = this.h[1];
      let left = -Ts.w / 2, right = Ts.w / 2, top = -Ts.h / 2, bottom = Ts.h / 2;
      if (hx === 'l') left = lx; if (hx === 'r') right = lx;
      if (hy === 't') top = ly; if (hy === 'b') bottom = ly;
      let w = right - left, h = bottom - top;
      const corner = hx !== 'c' && hy !== 'c';
      if (corner && !e.shiftKey) {
        const ratio = Ts.w / Ts.h;
        if (Math.abs(w) / ratio > Math.abs(h)) h = Math.sign(h || 1) * Math.abs(w) / ratio; else w = Math.sign(w || 1) * Math.abs(h) * ratio;
        if (hx === 'l') left = right - w; else right = left + w;
        if (hy === 't') top = bottom - h; else bottom = top + h;
      }
      if (e.altKey) { // scale from the centre
        const ww = hx === 'c' ? Ts.w : Math.abs(lx) * 2, hh = hy === 'c' ? Ts.h : Math.abs(ly) * 2;
        this.T = { ...Ts, w: Math.max(1, ww), h: Math.max(1, hh) };
      } else {
        const mx = (left + right) / 2, my = (top + bottom) / 2;
        this.T = { ...Ts, w: Math.max(1, Math.abs(right - left)), h: Math.max(1, Math.abs(bottom - top)), cx: Ts.cx + mx * c - my * s, cy: Ts.cy + mx * s + my * c };
      }
    }
    A.requestRender();
    A.status(`${Math.round(this.T.w)} × ${Math.round(this.T.h)} px · ${Math.round((this.T.rot * 180) / Math.PI)}°`);
  }
  up() { this.h = null; }
  overlay(ctx, v) {
    if (!this.layer) return;
    const cs = this.corners();
    const order = ['lt', 'rt', 'rb', 'lb'];
    ctx.save();
    ctx.strokeStyle = '#4d9fff';
    ctx.lineWidth = 1;
    ctx.beginPath();
    order.forEach((k, i) => { const s = v.toScreen(cs[k]); i ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y); });
    ctx.closePath();
    ctx.stroke();
    for (const k in cs) {
      const s = v.toScreen(cs[k]);
      ctx.fillStyle = '#fff';
      ctx.fillRect(s.x - 4, s.y - 4, 8, 8);
      ctx.strokeRect(s.x - 4, s.y - 4, 8, 8);
    }
    ctx.restore();
  }
  hidesSelection() { return true; }
  key(e) {
    if (e.key === 'Enter') { this.apply(); return true; }
    if (e.key === 'Escape') { this.cancelMode(); return true; }
    return false;
  }
  dblclick() { this.apply(); }
  apply() {
    const doc = A.doc();
    const l = this.layer;
    if (!l) return;
    doc.push(t('Free Transform'));
    const c = makeCanvas(doc.width, doc.height);
    this.render(c.getContext('2d'));
    l.canvas = c;
    if (doc.selection) doc.selection = null;
    doc.touch();
    this.layer = null;
    A.endTransform();
    A.refresh();
  }
  cancelMode() { this.layer = null; A.endTransform(); A.requestRender(); }
  cancel() {}
}

export function createTools() {
  return [
    new MoveTool(), new MarqueeTool('rect'), new MarqueeTool('ellipse'), new LassoTool(), new WandTool(), new CropTool(),
    new EyedropperTool(), new BrushTool(), new PencilTool(), new EraserTool(), new CloneTool(),
    new RetouchTool('blurtool', 'droplet', 'r', 'Blur Tool', (c) => blurCanvas(c, 4)),
    new RetouchTool('sharpentool', 'triangle', 'r', 'Sharpen Tool', (c) => sharpenFx.run(c, { amount: 120, radius: 1.2 })),
    new RetouchTool('dodge', 'sun', 'o', 'Dodge Tool', (c) => canvasFilter(c, 'brightness(1.35)')),
    new RetouchTool('burn', 'moon', 'o', 'Burn Tool', (c) => canvasFilter(c, 'brightness(0.7) saturate(1.1)')),
    new RetouchTool('sponge', 'droplets', 'o', 'Sponge Tool', (c) => canvasFilter(c, 'saturate(0.25)')),
    new BucketTool(), new GradientTool(),
    new TextTool(), new ShapeTool(), new HandTool(), new ZoomTool(),
  ];
}
