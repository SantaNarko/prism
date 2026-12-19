// Prism renderer: the whole editor UI
import ICONS from './icons.js';
import { Doc, Layer, BLEND_MODES, makeCanvas, cloneCanvas, renderText, opaqueBounds, hexToRgb } from './doc.js';
import * as Sel from './selection.js';
import { initTools, createTools, TransformMode, FONTS } from './tools.js';
import { ADJUSTMENTS, FILTERS, LAYER_STYLES, STYLE_CTX, blurCanvas } from './filters.js';
import * as IO from './io.js';
import { t, setLang, getLang } from './i18n.js';
import { runSelfTest } from './selftest.js';

const $ = (s, el = document) => el.querySelector(s);
const host = window.host;
const isMac = navigator.platform.toUpperCase().includes('MAC');
const MOD = isMac ? '⌘' : 'Ctrl+';

export const icon = (name, cls = 'i') => `<svg class="${cls}" viewBox="0 0 24 24">${ICONS[name] || ''}</svg>`;
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}

// ------------------------------------------------------------------ state
const S = {
  fg: '#000000', bg: '#ffffff',
  brush: { size: 24, hardness: 0.8, opacity: 1 },
  selMode: 'replace', feather: 0, tolerance: 32, contiguous: true, sampleAll: false, autoSelect: false,
  gradientType: 'linear', gradientToTransparent: false,
  shapeType: 'rect', shapeFill: 'fill', strokeWidth: 6,
  font: 'Arial', fontSize: 72, bold: false, italic: false, align: 'left',
  recentColors: [],
  retouchStrength: 0.5,
  grid: { on: false, size: 50 },
};
let recentList = [];
const docs = [];
let cur = -1;
let tools = [];
let tool = null;
let transform = null;
let clipboard = null;
let lastFilter = null;
let spaceHand = false;

const doc = () => docs[cur] || null;

// ------------------------------------------------------------------ view
const stageEl = $('#stage');
const viewEl = $('#view');
const vctx = viewEl.getContext('2d');
let dpr = window.devicePixelRatio || 1;
let renderQueued = false;
let checker = null;
let antsOffset = 0;

const view = {
  get zoom() { return doc() ? doc().zoom : 1; },
  get panX() { return doc() ? doc().panX : 0; },
  get panY() { return doc() ? doc().panY : 0; },
  toScreen(p) { return { x: p.x * this.zoom + this.panX, y: p.y * this.zoom + this.panY }; },
  toDoc(sx, sy) { return { x: (sx - this.panX) / this.zoom, y: (sy - this.panY) / this.zoom }; },
  setPan(x, y) { const d = doc(); if (!d) return; d.panX = x; d.panY = y; viewChanged(); },
  setZoom(z, sx, sy) {
    const d = doc();
    if (!d) return;
    z = Math.min(64, Math.max(0.02, z));
    if (sx === undefined) { sx = stageEl.clientWidth / 2; sy = stageEl.clientHeight / 2; }
    const p = this.toDoc(sx, sy);
    d.zoom = z;
    d.panX = sx - p.x * z;
    d.panY = sy - p.y * z;
    viewChanged();
  },
  zoomAt(f, sx, sy) { this.setZoom(this.zoom * f, sx, sy); },
  fit() {
    const d = doc();
    if (!d) return;
    const W = stageEl.clientWidth, H = stageEl.clientHeight;
    const z = Math.min((W - 60) / d.width, (H - 60) / d.height, 1);
    d.zoom = Math.max(0.02, z);
    d.panX = Math.round((W - d.width * d.zoom) / 2);
    d.panY = Math.round((H - d.height * d.zoom) / 2);
    d.fitted = true;
    viewChanged();
  },
  actual() { this.setZoom(1); },
};

function viewChanged() {
  requestRender();
  updateStatus();
  if (tool && tool.viewChanged) tool.viewChanged();
}

function resize() {
  dpr = window.devicePixelRatio || 1;
  viewEl.width = Math.round(stageEl.clientWidth * dpr);
  viewEl.height = Math.round(stageEl.clientHeight * dpr);
  const d = doc();
  if (d && !d.fitted) view.fit();
  requestRender();
}
new ResizeObserver(resize).observe(stageEl);

function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

function checkerPattern() {
  if (checker) return checker;
  const c = makeCanvas(16, 16);
  const x = c.getContext('2d');
  x.fillStyle = '#ffffff'; x.fillRect(0, 0, 16, 16);
  x.fillStyle = '#d9d9d9'; x.fillRect(0, 0, 8, 8); x.fillRect(8, 8, 8, 8);
  checker = vctx.createPattern(c, 'repeat');
  return checker;
}

function activeTool() { return transform || tool; }

function render() {
  const W = viewEl.width / dpr, H = viewEl.height / dpr;
  vctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  vctx.fillStyle = '#141518';
  vctx.fillRect(0, 0, W, H);
  const d = doc();
  if (!d) return;
  const z = d.zoom;
  const x0 = d.panX, y0 = d.panY, w = d.width * z, hh = d.height * z;
  // shadow + checkerboard
  vctx.save();
  vctx.shadowColor = 'rgba(0,0,0,.5)';
  vctx.shadowBlur = 18;
  vctx.fillStyle = checkerPattern();
  vctx.translate(x0, y0);
  vctx.fillRect(0, 0, w, hh);
  vctx.restore();
  // image
  const at = activeTool();
  const ov = at && at.preview ? at.preview() : null;
  const img = d.composite(ov ? { override: ov } : {});
  vctx.save();
  vctx.imageSmoothingEnabled = z < 2;
  vctx.imageSmoothingQuality = 'high';
  vctx.drawImage(img, x0, y0, w, hh);
  vctx.restore();
  if (z >= 8) drawPixelGrid(d);
  if (S.grid.on) drawGrid(d);
  // selection
  if (d.selection && !(at && at.hidesSelection && at.hidesSelection())) drawAnts(vctx, d.selection);
  // tool overlay
  if (at && at.overlay) { vctx.save(); at.overlay(vctx, view); vctx.restore(); }
  drawBrushCursor();
}

function drawGrid(d) {
  const z = d.zoom, step = S.grid.size * z;
  if (step < 4) return;
  const W = viewEl.width / dpr, H = viewEl.height / dpr;
  const x0 = Math.max(0, d.panX), y0 = Math.max(0, d.panY), x1 = Math.min(W, d.panX + d.width * z), y1 = Math.min(H, d.panY + d.height * z);
  vctx.save();
  vctx.lineWidth = 1;
  for (let pass = 0; pass < 2; pass++) {
    vctx.strokeStyle = pass ? 'rgba(80,170,255,.55)' : 'rgba(0,0,0,.25)';
    vctx.beginPath();
    for (let gx = 0; gx <= d.width; gx += S.grid.size) { const sx = Math.round(gx * z + d.panX) + 0.5 + (pass ? 0 : 1); if (sx >= x0 - 1 && sx <= x1 + 1) { vctx.moveTo(sx, y0); vctx.lineTo(sx, y1); } }
    for (let gy = 0; gy <= d.height; gy += S.grid.size) { const sy = Math.round(gy * z + d.panY) + 0.5 + (pass ? 0 : 1); if (sy >= y0 - 1 && sy <= y1 + 1) { vctx.moveTo(x0, sy); vctx.lineTo(x1, sy); } }
    vctx.stroke();
  }
  vctx.restore();
}
function setGrid(patch) { Object.assign(S.grid, patch); host.setSettings({ grid: { ...S.grid } }); requestRender(); }

function drawPixelGrid(d) {
  const z = d.zoom;
  const W = viewEl.width / dpr, H = viewEl.height / dpr;
  const a = view.toDoc(0, 0), b = view.toDoc(W, H);
  vctx.save();
  vctx.strokeStyle = 'rgba(128,128,128,.35)';
  vctx.lineWidth = 1;
  vctx.beginPath();
  for (let x = Math.max(0, Math.floor(a.x)); x <= Math.min(d.width, Math.ceil(b.x)); x++) { const sx = Math.round(x * z + d.panX) + 0.5; vctx.moveTo(sx, Math.max(0, d.panY)); vctx.lineTo(sx, Math.min(H, d.panY + d.height * z)); }
  for (let y = Math.max(0, Math.floor(a.y)); y <= Math.min(d.height, Math.ceil(b.y)); y++) { const sy = Math.round(y * z + d.panY) + 0.5; vctx.moveTo(Math.max(0, d.panX), sy); vctx.lineTo(Math.min(W, d.panX + d.width * z), sy); }
  vctx.stroke();
  vctx.restore();
}

function drawAnts(ctx, mask) {
  const p = Sel.outlinePath(mask);
  const z = view.zoom;
  ctx.save();
  ctx.translate(view.panX, view.panY);
  ctx.scale(z, z);
  ctx.lineWidth = 1 / z;
  ctx.setLineDash([4 / z, 4 / z]);
  ctx.strokeStyle = '#000';
  ctx.lineDashOffset = -antsOffset / z;
  ctx.stroke(p);
  ctx.strokeStyle = '#fff';
  ctx.lineDashOffset = (-antsOffset + 4) / z;
  ctx.stroke(p);
  ctx.restore();
}
setInterval(() => { if (doc() && doc().selection) { antsOffset = (antsOffset + 1) % 8; requestRender(); } }, 90);

let mouse = null;
function drawBrushCursor() {
  const at = activeTool();
  if (!mouse || !at || !at.brushCursor || spaceHand) return;
  const r = Math.max(1, (S.brush.size * view.zoom) / 2);
  vctx.save();
  vctx.beginPath();
  vctx.arc(mouse.x, mouse.y, r, 0, Math.PI * 2);
  vctx.strokeStyle = 'rgba(0,0,0,.8)'; vctx.lineWidth = 1.5; vctx.stroke();
  vctx.strokeStyle = 'rgba(255,255,255,.9)'; vctx.lineWidth = 0.8; vctx.stroke();
  if (r < 4) { vctx.beginPath(); vctx.moveTo(mouse.x - 6, mouse.y); vctx.lineTo(mouse.x + 6, mouse.y); vctx.moveTo(mouse.x, mouse.y - 6); vctx.lineTo(mouse.x, mouse.y + 6); vctx.stroke(); }
  vctx.restore();
}

// ------------------------------------------------------------------ pointer input
let dragging = false;
function setCursor(c) { viewEl.style.cursor = c; }

viewEl.addEventListener('pointerdown', (e) => {
  const d = doc();
  if (!d) return;
  viewEl.setPointerCapture(e.pointerId);
  const p = view.toDoc(e.offsetX, e.offsetY);
  if (e.button === 1 || spaceHand) {
    dragging = 'pan';
    panStart = { x: e.clientX, y: e.clientY, px: d.panX, py: d.panY };
    setCursor('grabbing');
    return;
  }
  if (e.button !== 0) return;
  const at = activeTool();
  if (!at) return;
  dragging = at.down(p, e) ? 'tool' : false;
  requestRender();
});
let panStart = null;
viewEl.addEventListener('pointermove', (e) => {
  mouse = { x: e.offsetX, y: e.offsetY };
  const d = doc();
  if (!d) return;
  const p = view.toDoc(e.offsetX, e.offsetY);
  $('#cursorInfo').textContent = p.x >= 0 && p.y >= 0 && p.x < d.width && p.y < d.height ? `${Math.floor(p.x)}, ${Math.floor(p.y)}` : '';
  if (dragging === 'pan') { view.setPan(panStart.px + e.clientX - panStart.x, panStart.py + e.clientY - panStart.y); return; }
  const at = activeTool();
  if (dragging === 'tool' && at && at.move) {
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of evs.length ? evs : [e]) at.move(view.toDoc(ev.offsetX, ev.offsetY), ev);
  } else if (at && at.hover && !spaceHand) at.hover(p, e);
  requestRender();
});
viewEl.addEventListener('pointerup', (e) => {
  if (dragging === 'pan') { dragging = false; setCursor(spaceHand ? 'grab' : (activeTool() || {}).cursor || 'default'); return; }
  if (dragging === 'tool') {
    dragging = false;
    const at = activeTool();
    if (at && at.up) at.up(view.toDoc(e.offsetX, e.offsetY), e);
  }
  requestRender();
});
viewEl.addEventListener('pointerleave', () => { mouse = null; requestRender(); });
viewEl.addEventListener('dblclick', () => { const at = activeTool(); if (at && at.dblclick) at.dblclick(); });
viewEl.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (!doc()) return;
  if (e.ctrlKey || e.metaKey || e.altKey) {
    view.zoomAt(Math.exp(-e.deltaY * (e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 50 ? 0.01 : 0.0025)), e.offsetX, e.offsetY);
  } else {
    view.setPan(view.panX - (e.shiftKey ? e.deltaY : e.deltaX), view.panY - (e.shiftKey ? 0 : e.deltaY));
  }
}, { passive: false });
viewEl.addEventListener('contextmenu', (e) => { e.preventDefault(); if (doc()) layerMenu(e.clientX, e.clientY); });

// ------------------------------------------------------------------ app api for tools
const A = {
  S, doc, view, stageEl,
  refresh: () => refreshAll(),
  requestRender,
  status: (s) => { $('#statusMsg').textContent = s; },
  toast,
  setCursor,
  drawAnts,
  setColor,
  layerAt(p) {
    const d = doc();
    const x = Math.floor(p.x), y = Math.floor(p.y);
    if (x < 0 || y < 0 || x >= d.width || y >= d.height) return null;
    for (let i = d.layers.length - 1; i >= 0; i--) {
      const l = d.layers[i];
      if (!l.visible) continue;
      if (l.canvas.getContext('2d').getImageData(x, y, 1, 1).data[3] > 10) return l;
    }
    return null;
  },
  cropTo,
  endTransform() { transform = null; renderOptions(); setCursor(tool ? tool.cursor : 'default'); },
};
initTools(A);

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), 2600);
}

// ------------------------------------------------------------------ documents
function addDoc(d) {
  docs.push(d);
  cur = docs.length - 1;
  d.fitted = false;
  resize();
  view.fit();
  refreshAll();
}

function switchDoc(i) {
  if (tool && tool.deactivate) tool.deactivate();
  cur = i;
  if (tool && tool.activate) tool.activate();
  if (doc() && !doc().fitted) view.fit();
  refreshAll();
}

async function closeDoc(i) {
  const d = docs[i];
  if (!d) return;
  if (d.dirty) {
    const r = await ask(t('Save changes?'), `${t('Do you want to save the changes to')} “${d.name}”?`, [t('Don’t Save'), t('Cancel'), t('Save')]);
    if (r === 1 || r === -1) return false;
    if (r === 2 && !(await saveDoc(d))) return false;
  }
  if (tool && tool.deactivate && i === cur) tool.deactivate();
  docs.splice(i, 1);
  cur = Math.min(cur, docs.length - 1);
  if (cur >= 0 && i <= cur && cur > 0 && i < cur) cur--;
  refreshAll();
  return true;
}

function newDocDialog() {
  const presets = [
    ['HD 1920 × 1080', 1920, 1080], ['4K 3840 × 2160', 3840, 2160], ['Square 1080 × 1080', 1080, 1080],
    ['Story 1080 × 1920', 1080, 1920], ['A4 (300 dpi)', 2480, 3508], ['YouTube thumbnail', 1280, 720], ['Icon 1024 × 1024', 1024, 1024],
  ];
  const name = h('input', { type: 'text', value: t('Untitled') + ' ' + (docs.length + 1) });
  const w = h('input', { type: 'number', value: 1920, min: 1, max: 16000 });
  const hh = h('input', { type: 'number', value: 1080, min: 1, max: 16000 });
  const bgSel = h('select', {}, h('option', { value: '#ffffff' }, t('White')), h('option', { value: '#000000' }, t('Black')), h('option', { value: 'transparent' }, t('Transparent')), h('option', { value: 'bg' }, t('Background color')));
  const pres = h('div', { class: 'presets' }, presets.map(([n, pw, ph]) => h('button', { onclick: () => { w.value = pw; hh.value = ph; } }, t(n))));
  modal(t('New Image'), [
    field(t('Name'), name),
    h('div', { class: 'field' }, h('span', {}, t('Presets')), pres),
    h('div', { class: 'grid2' }, field(t('Width (px)'), w), field(t('Height (px)'), hh)),
    field(t('Background'), bgSel),
  ], () => {
    const W = clampInt(w.value, 1, 16000), H = clampInt(hh.value, 1, 16000);
    const bg = bgSel.value === 'bg' ? S.bg : bgSel.value;
    addDoc(new Doc(W, H, name.value.trim() || t('Untitled'), bg));
  }, { ok: t('Create') });
}
const clampInt = (v, a, b) => Math.min(b, Math.max(a, Math.round(Number(v) || a)));

async function openFiles() {
  const files = await host.openDialog();
  for (const f of files) await openFileData(f);
}
async function openPath(p) {
  try { await openFileData(await host.readFile(p)); } catch (e) { toast(t('Could not open the file: ') + e.message); }
}
async function openFileData(f) {
  try {
    const d = await IO.openBytes(f.data, f.name);
    if (/\.(prism|psd)$/i.test(f.name)) d.path = f.path;
    if (f.path) { host.addRecent(f.path); refreshRecent(); }
    addDoc(d);
  } catch (e) {
    console.error(e);
    toast(t('Could not open the file: ') + (e.message || e));
  }
}

async function saveDoc(d = doc(), as = false) {
  if (!d) return false;
  let p = d.path;
  if (as || !p || !/\.(prism|psd)$/i.test(p)) {
    p = await host.saveDialog(d.name + '.prism', [{ name: 'Prism project', extensions: ['prism'] }, { name: 'Photoshop document', extensions: ['psd'] }]);
    if (!p) return false;
  }
  try {
    const data = /\.psd$/i.test(p) ? IO.savePsd(d) : IO.savePrism(d);
    await host.writeFile(p, data);
    d.path = p;
    d.name = IO.baseName(p.split(/[\\/]/).pop());
    d.dirty = false;
    refreshAll();
    toast(t('Saved'));
    return true;
  } catch (e) {
    toast(t('Could not save: ') + e.message);
    return false;
  }
}

function exportDialog() {
  const d = doc();
  if (!d) return;
  const fmt = h('select', {}, h('option', { value: 'image/png' }, 'PNG'), h('option', { value: 'image/jpeg' }, 'JPEG'), h('option', { value: 'image/webp' }, 'WebP'));
  const q = h('input', { type: 'range', min: 10, max: 100, value: 90 });
  const qv = h('span', { class: 'val' }, '90');
  q.addEventListener('input', () => (qv.textContent = q.value));
  const qrow = field(t('Quality'), h('div', { class: 'slider' }, q, qv));
  const upd = () => (qrow.style.display = fmt.value === 'image/png' ? 'none' : '');
  fmt.addEventListener('change', upd);
  upd();
  modal(t('Export Image'), [field(t('Format'), fmt), qrow, h('div', { style: 'color:var(--muted)' }, `${d.width} × ${d.height} px`)], async () => {
    const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[fmt.value];
    const p = await host.saveDialog(`${d.name}.${ext}`, [{ name: ext.toUpperCase(), extensions: [ext] }]);
    if (!p) return;
    const data = await IO.exportImage(d, fmt.value, Number(q.value) / 100);
    await host.writeFile(p, data);
    toast(t('Exported'));
  }, { ok: t('Export…') });
}

// ------------------------------------------------------------------ document operations
function guard(fn) { return (...a) => { const d = doc(); if (!d) return; commitText(); return fn(d, ...a); }; }
function commitText() { const tt = tools.find((x) => x.id === 'text'); if (tt && tt.editing) tt.commit(); }

const ops = {
  undo: guard((d) => { if (transform) { transform.cancelMode(); return; } if (activeTool() && activeTool().cancel) activeTool().cancel(); const l = d.undo(); if (l) A.status(t('Undo') + ': ' + l); refreshAll(); }),
  redo: guard((d) => { const l = d.redo(); if (l) A.status(t('Redo') + ': ' + l); refreshAll(); }),
  selectAll: guard((d) => { d.push(t('Select All')); d.selection = Sel.allMask(d.width, d.height); refreshAll(); }),
  deselect: guard((d) => { if (!d.selection) return; d.push(t('Deselect')); d.selection = null; refreshAll(); }),
  invertSel: guard((d) => { d.push(t('Inverse')); d.selection = Sel.invert(d.selection, d.width, d.height); refreshAll(); }),
  selectLayerPixels: guard((d, l = d.active) => {
    if (!l) return;
    d.push(t('Select Layer Pixels'));
    const m = makeCanvas(d.width, d.height);
    m.getContext('2d').drawImage(l.canvas, 0, 0);
    d.selection = Sel.isEmpty(m) ? null : m;
    refreshAll();
  }),
  modifySel: guard((d, kind) => {
    if (!d.selection) return toast(t('Make a selection first.'));
    const label = { feather: t('Feather'), expand: t('Expand'), contract: t('Contract') }[kind];
    numberDialog(label, t('Pixels'), 5, 1, 200, (px) => {
      d.push(label);
      let m = d.selection;
      if (kind === 'feather') m = blurCanvas(m, px);
      else {
        const b = makeCanvas(d.width, d.height);
        const bc = b.getContext('2d');
        bc.filter = `blur(${px / 2}px)`;
        bc.drawImage(m, 0, 0);
        const img = bc.getImageData(0, 0, d.width, d.height);
        const th = kind === 'expand' ? 8 : 247;
        for (let i = 3; i < img.data.length; i += 4) { const v = img.data[i] > th ? 255 : 0; img.data[i - 3] = img.data[i - 2] = img.data[i - 1] = 255; img.data[i] = v; }
        bc.putImageData(img, 0, 0);
        m = b;
      }
      d.selection = Sel.isEmpty(m) ? null : m;
      refreshAll();
    });
  }),
  cut: guard((d) => { if (ops.copy()) ops.clear(t('Cut')); }),
  copy: guard((d, merged = false) => {
    const src = merged ? d.composite() : d.active && d.active.canvas;
    if (!src) return false;
    const piece = d.selection ? Sel.clipToMask(cloneCanvas(src), d.selection) : cloneCanvas(src);
    const b = opaqueBounds(piece);
    if (!b) { toast(t('There is nothing to copy here.')); return false; }
    const c = makeCanvas(b.w, b.h);
    c.getContext('2d').drawImage(piece, -b.x, -b.y);
    clipboard = { canvas: c, x: b.x, y: b.y };
    c.toBlob((blob) => { try { navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); } catch {} }, 'image/png');
    A.status(t('Copied'));
    return true;
  }),
  paste: async (inPlace = false) => {
    // try the system clipboard first
    try {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        const type = it.types.find((x) => x.startsWith('image/'));
        if (type) {
          const blob = await it.getType(type);
          const bmp = await createImageBitmap(blob);
          const c = makeCanvas(bmp.width, bmp.height);
          c.getContext('2d').drawImage(bmp, 0, 0);
          if (clipboard && clipboard.canvas.width === c.width && clipboard.canvas.height === c.height) return pasteCanvas(clipboard.canvas, inPlace ? clipboard : null);
          return pasteCanvas(c, null);
        }
      }
    } catch {}
    if (clipboard) pasteCanvas(clipboard.canvas, inPlace ? clipboard : null);
  },
  clear: guard((d, label) => {
    const l = d.active;
    if (!l || l.locked) return;
    d.push(label || t('Clear'));
    if (l.text) { l.text = null; }
    const ctx = d.writable(l);
    if (d.selection) { ctx.globalCompositeOperation = 'destination-out'; ctx.drawImage(d.selection, 0, 0); ctx.globalCompositeOperation = 'source-over'; }
    else ctx.clearRect(0, 0, d.width, d.height);
    d.touch();
    refreshAll();
  }),
  fill: guard((d, color) => {
    const l = d.active;
    if (!l || l.locked) return;
    d.push(t('Fill'));
    l.text = null;
    const ctx = d.writable(l);
    const f = makeCanvas(d.width, d.height);
    const fc = f.getContext('2d');
    fc.fillStyle = color;
    fc.fillRect(0, 0, d.width, d.height);
    if (d.selection) Sel.clipToMask(f, d.selection);
    ctx.drawImage(f, 0, 0);
    d.touch();
    refreshAll();
  }),
  stroke: guard((d) => {
    if (!d.selection) return toast(t('Make a selection first.'));
    numberDialog(t('Stroke'), t('Width (px)'), 4, 1, 200, (px) => {
      const l = d.active;
      if (!l || l.locked) return;
      d.push(t('Stroke'));
      const grown = makeCanvas(d.width, d.height);
      const gc = grown.getContext('2d');
      gc.filter = `blur(${px / 2}px)`;
      gc.drawImage(d.selection, 0, 0);
      const img = gc.getImageData(0, 0, d.width, d.height);
      const [r, g, b] = hexToRgb(S.fg);
      for (let i = 0; i < img.data.length; i += 4) { const a = img.data[i + 3] > 8 ? 255 : 0; img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = a; }
      gc.putImageData(img, 0, 0);
      gc.filter = 'none';
      gc.globalCompositeOperation = 'destination-out';
      const inner = makeCanvas(d.width, d.height);
      const ic = inner.getContext('2d');
      ic.filter = `blur(${px / 2}px)`;
      ic.drawImage(d.selection, 0, 0);
      const ii = ic.getImageData(0, 0, d.width, d.height);
      for (let i = 3; i < ii.data.length; i += 4) ii.data[i] = ii.data[i] > 247 ? 255 : 0;
      ic.putImageData(ii, 0, 0);
      gc.drawImage(inner, 0, 0);
      l.text = null;
      d.writable(l).drawImage(grown, 0, 0);
      d.touch();
      refreshAll();
    });
  }),
  newLayer: guard((d) => { d.push(t('New Layer')); d.addLayer(`${t('Layer')} ${d.layers.length}`); refreshAll(); }),
  duplicateLayer: guard((d) => {
    const l = d.active;
    if (!l) return;
    d.push(t('Duplicate Layer'));
    const n = d.addLayer(l.name + ' ' + t('copy'));
    Object.assign(n, { canvas: cloneCanvas(l.canvas), opacity: l.opacity, blend: l.blend, visible: l.visible, text: l.text ? { ...l.text } : null });
    d.touch();
    refreshAll();
  }),
  layerViaCopy: guard((d) => {
    const l = d.active;
    if (!l) return;
    if (!d.selection) return ops.duplicateLayer();
    d.push(t('Layer via Copy'));
    const c = Sel.clipToMask(cloneCanvas(l.canvas), d.selection);
    const n = d.addLayer(l.name + ' ' + t('copy'));
    n.canvas = c;
    d.touch();
    refreshAll();
  }),
  deleteLayer: guard((d) => {
    if (d.layers.length <= 1) return toast(t('An image needs at least one layer.'));
    const i = d.activeIndex;
    d.push(t('Delete Layer'));
    d.layers.splice(i, 1);
    d.activeId = d.layers[Math.max(0, i - 1)].id;
    d.touch();
    refreshAll();
  }),
  mergeDown: guard((d) => {
    const i = d.activeIndex;
    if (i <= 0) return;
    const top = d.layers[i], below = d.layers[i - 1];
    d.push(t('Merge Down'));
    below.text = null;
    const ctx = d.writable(below);
    ctx.globalAlpha = top.visible ? top.opacity : 0;
    ctx.globalCompositeOperation = top.blend;
    ctx.drawImage(top.canvas, 0, 0);
    d.layers.splice(i, 1);
    d.activeId = below.id;
    d.touch();
    refreshAll();
  }),
  mergeVisible: guard((d) => {
    d.push(t('Merge Visible'));
    const flat = d.composite();
    const keep = d.layers.filter((l) => !l.visible);
    const l = new Layer(d.width, d.height, t('Merged'));
    l.canvas = cloneCanvas(flat);
    d.layers = [...keep, l];
    d.activeId = l.id;
    d.touch();
    refreshAll();
  }),
  flatten: guard((d) => {
    d.push(t('Flatten Image'));
    const l = new Layer(d.width, d.height, 'Background');
    const ctx = l.ctx;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, d.width, d.height);
    ctx.drawImage(d.composite(), 0, 0);
    d.layers = [l];
    d.activeId = l.id;
    d.touch();
    refreshAll();
  }),
  rasterize: guard((d) => { const l = d.active; if (l && l.text) { d.push(t('Rasterize Text')); l.text = null; d.touch(); refreshAll(); } }),
  arrange: guard((d, dir) => {
    const i = d.activeIndex;
    const j = dir === 'top' ? d.layers.length - 1 : dir === 'bottom' ? 0 : i + (dir === 'up' ? 1 : -1);
    if (j < 0 || j >= d.layers.length || j === i) return;
    d.push(t('Arrange Layer'));
    const [l] = d.layers.splice(i, 1);
    d.layers.splice(j, 0, l);
    d.touch();
    refreshAll();
  }),
  flipLayer: guard((d, axis) => {
    const l = d.active;
    if (!l || l.locked) return;
    d.push(axis === 'h' ? t('Flip Horizontal') : t('Flip Vertical'));
    l.text = null;
    l.canvas = flipCanvas(l.canvas, axis);
    d.touch();
    refreshAll();
  }),
  flipImage: guard((d, axis) => {
    d.push(axis === 'h' ? t('Flip Canvas Horizontal') : t('Flip Canvas Vertical'));
    for (const l of d.layers) { l.text = null; l.canvas = flipCanvas(l.canvas, axis); }
    if (d.selection) d.selection = flipCanvas(d.selection, axis);
    d.touch();
    refreshAll();
  }),
  rotateImage: guard((d, deg) => {
    d.push(t('Rotate Canvas'));
    const swap = deg % 180 !== 0;
    const W = swap ? d.height : d.width, H = swap ? d.width : d.height;
    const rot = (c) => {
      const n = makeCanvas(W, H);
      const x = n.getContext('2d');
      x.translate(W / 2, H / 2);
      x.rotate((deg * Math.PI) / 180);
      x.drawImage(c, -c.width / 2, -c.height / 2);
      return n;
    };
    for (const l of d.layers) { l.text = null; l.canvas = rot(l.canvas); }
    if (d.selection) d.selection = rot(d.selection);
    d.width = W; d.height = H;
    d.touch();
    view.fit();
    refreshAll();
  }),
  cropToSelection: guard((d) => {
    if (!d.selection) return toast(t('Make a selection first.'));
    const b = Sel.maskBounds(d.selection);
    if (b) cropTo(b);
  }),
  trim: guard((d) => { const b = opaqueBounds(d.composite()); if (b) cropTo(b); }),
  imageSize: guard((d) => imageSizeDialog(d)),
  canvasSize: guard((d) => canvasSizeDialog(d)),
  freeTransform: guard((d) => {
    if (transform) return;
    const tr = new TransformMode();
    if (tr.begin()) { transform = tr; renderOptions(); requestRender(); }
  }),
};

function flipCanvas(c, axis) {
  const n = makeCanvas(c.width, c.height);
  const x = n.getContext('2d');
  if (axis === 'h') { x.translate(c.width, 0); x.scale(-1, 1); } else { x.translate(0, c.height); x.scale(1, -1); }
  x.drawImage(c, 0, 0);
  return n;
}

function pasteCanvas(c, at) {
  let d = doc();
  if (!d) { d = new Doc(c.width, c.height, t('Pasted'), 'transparent'); d.layers = []; addDoc(d); d.push(t('Paste')); }
  else d.push(t('Paste'));
  const l = d.addLayer(t('Pasted Layer'));
  const x = at ? at.x : Math.round((d.width - c.width) / 2), y = at ? at.y : Math.round((d.height - c.height) / 2);
  l.ctx.drawImage(c, x, y);
  d.selection = null;
  d.touch();
  refreshAll();
}

function cropTo(r) {
  const d = doc();
  d.push(t('Crop'));
  for (const l of d.layers) {
    const n = makeCanvas(r.w, r.h);
    n.getContext('2d').drawImage(l.canvas, -r.x, -r.y);
    l.canvas = n;
    if (l.text) { l.text.x -= r.x; l.text.y -= r.y; }
  }
  if (d.selection) {
    const n = makeCanvas(r.w, r.h);
    n.getContext('2d').drawImage(d.selection, -r.x, -r.y);
    d.selection = Sel.isEmpty(n) ? null : n;
  }
  d.width = r.w; d.height = r.h;
  d.touch();
  view.fit();
  refreshAll();
}

function imageSizeDialog(d) {
  const w = h('input', { type: 'number', value: d.width, min: 1, max: 16000 });
  const hh = h('input', { type: 'number', value: d.height, min: 1, max: 16000 });
  const keep = h('input', { type: 'checkbox', checked: true });
  const ratio = d.width / d.height;
  w.addEventListener('input', () => { if (keep.checked) hh.value = Math.max(1, Math.round(w.value / ratio)); });
  hh.addEventListener('input', () => { if (keep.checked) w.value = Math.max(1, Math.round(hh.value * ratio)); });
  modal(t('Image Size'), [
    h('div', { class: 'grid2' }, field(t('Width (px)'), w), field(t('Height (px)'), hh)),
    h('label', { class: 'chk' }, keep, t('Keep proportions')),
  ], () => {
    const W = clampInt(w.value, 1, 16000), H = clampInt(hh.value, 1, 16000);
    d.push(t('Image Size'));
    const sx = W / d.width, sy = H / d.height;
    for (const l of d.layers) {
      if (l.text) { l.text.x *= sx; l.text.y *= sy; l.text.size = Math.max(1, Math.round(l.text.size * Math.min(sx, sy))); renderText(l, W, H); continue; }
      l.canvas = resample(l.canvas, W, H);
    }
    if (d.selection) d.selection = resample(d.selection, W, H);
    d.width = W; d.height = H;
    d.touch();
    view.fit();
    refreshAll();
  });
}

function resample(src, W, H) {
  // step down in halves for good quality when shrinking a lot
  let c = src;
  while (c.width / 2 > W && c.height / 2 > H) {
    const n = makeCanvas(Math.round(c.width / 2), Math.round(c.height / 2));
    const x = n.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.drawImage(c, 0, 0, n.width, n.height);
    c = n;
  }
  const out = makeCanvas(W, H);
  const x = out.getContext('2d');
  x.imageSmoothingQuality = 'high';
  x.drawImage(c, 0, 0, W, H);
  return out;
}

function canvasSizeDialog(d) {
  const w = h('input', { type: 'number', value: d.width, min: 1, max: 16000 });
  const hh = h('input', { type: 'number', value: d.height, min: 1, max: 16000 });
  let anchor = [1, 1];
  const grid = h('div', { class: 'anchor' });
  const draw = () => {
    grid.innerHTML = '';
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) grid.append(h('button', { class: anchor[0] === x && anchor[1] === y ? 'on' : '', onclick: () => { anchor = [x, y]; draw(); } }));
  };
  draw();
  modal(t('Canvas Size'), [h('div', { class: 'grid2' }, field(t('Width (px)'), w), field(t('Height (px)'), hh)), field(t('Anchor'), grid)], () => {
    const W = clampInt(w.value, 1, 16000), H = clampInt(hh.value, 1, 16000);
    const ox = Math.round(((W - d.width) * anchor[0]) / 2), oy = Math.round(((H - d.height) * anchor[1]) / 2);
    d.push(t('Canvas Size'));
    for (const l of d.layers) {
      const n = makeCanvas(W, H);
      n.getContext('2d').drawImage(l.canvas, ox, oy);
      l.canvas = n;
      if (l.text) { l.text.x += ox; l.text.y += oy; }
    }
    if (d.selection) { const n = makeCanvas(W, H); n.getContext('2d').drawImage(d.selection, ox, oy); d.selection = n; }
    d.width = W; d.height = H;
    d.touch();
    view.fit();
    refreshAll();
  });
}

// ------------------------------------------------------------------ adjustments & filters
function runFilter(f, again = false) {
  const d = doc();
  if (!d) return;
  commitText();
  const l = d.active;
  if (!l || l.locked) return toast(t('Choose an unlocked layer first.'));
  if (l.text) { if (!confirm(t('This is a text layer. Turn it into pixels so you can paint on it?'))) return; d.push(t('Rasterize Text')); l.text = null; d.touch(); }
  const original = l.canvas;
  const apply = (params) => {
    const out = f.run(original, params);
    if (!d.selection) return out;
    const c = cloneCanvas(original);
    const x = c.getContext('2d');
    x.globalCompositeOperation = 'destination-out';
    x.drawImage(d.selection, 0, 0);
    x.globalCompositeOperation = 'source-over';
    x.drawImage(Sel.clipToMask(out, d.selection), 0, 0);
    return c;
  };
  const commit = (params) => {
    d.push(t(f.name.replace('…', '')));
    l.canvas = apply(params);
    d.touch();
    lastFilter = { f, params };
    refreshAll();
  };
  const defaults = Object.fromEntries(f.params.map((p) => [p.key, p.def]));
  if (again && lastFilter && lastFilter.f === f) return commit(lastFilter.params);
  if (!f.params.length) return commit({});
  const params = { ...(lastFilter && lastFilter.f === f ? lastFilter.params : defaults) };
  let previewCanvas = null;
  let timer = null;
  const preview = { id: l.id, canvas: null };
  const prevTool = { preview: () => (previewCanvas ? preview : null) };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!previewOn.checked) { previewCanvas = null; requestRender(); return; }
      previewCanvas = apply(params);
      preview.canvas = previewCanvas;
      requestRender();
    }, 60);
  };
  const previewOn = h('input', { type: 'checkbox', checked: true, onchange: schedule });
  const fields = f.params.map((p) => sliderField(t(p.label), p, params[p.key], (v) => { params[p.key] = v; schedule(); }));
  transform = prevTool; // reuse the transform slot so the view shows the preview
  schedule();
  modal(t(f.name.replace('…', '')), [...fields, h('label', { class: 'chk' }, previewOn, t('Preview'))],
    () => { transform = null; commit(params); },
    { onCancel: () => { transform = null; requestRender(); }, left: h('button', { class: 'btn', onclick: () => { Object.assign(params, defaults); fields.forEach((el, i) => el._set(defaults[f.params[i].key])); schedule(); } }, t('Reset')) });
}

function sliderField(label, p, value, onChange) {
  const r = h('input', { type: 'range', min: p.min, max: p.max, step: p.step || 1, value });
  const n = h('input', { type: 'number', min: p.min, max: p.max, step: p.step || 1, value });
  r.addEventListener('input', () => { n.value = r.value; onChange(Number(r.value)); });
  n.addEventListener('input', () => { r.value = n.value; onChange(Number(n.value)); });
  const el = field(label, h('div', { class: 'slider' }, r, n));
  el._set = (v) => { r.value = v; n.value = v; };
  return el;
}

// ------------------------------------------------------------------ dialogs
function field(label, control) { return h('label', { class: 'field' }, h('span', {}, label), control); }

let modalOpen = false;
function modal(title, body, onOk, opts = {}) {
  const layer = $('#modalLayer');
  layer.innerHTML = '';
  modalOpen = true;
  const close = () => { layer.classList.remove('on'); layer.innerHTML = ''; modalOpen = false; document.removeEventListener('keydown', onKey, true); };
  const ok = async () => { if (onOk) { const r = await onOk(); if (r === false) return; } close(); };
  const cancel = () => { close(); opts.onCancel && opts.onCancel(); };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
    if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA') { e.preventDefault(); e.stopPropagation(); ok(); }
  };
  document.addEventListener('keydown', onKey, true);
  const dlg = h('div', { class: 'dialog' + (opts.wide ? ' wide' : '') },
    h('header', {}, title),
    h('div', { class: 'body' }, body),
    h('footer', {}, opts.left ? h('div', { class: 'left' }, opts.left) : null,
      opts.noCancel ? null : h('button', { class: 'btn', onclick: cancel }, opts.cancel || t('Cancel')),
      onOk || opts.ok ? h('button', { class: 'btn primary', onclick: ok }, opts.ok || t('OK')) : null));
  layer.append(dlg);
  layer.classList.add('on');
  layer.onmousedown = (e) => { if (e.target === layer) cancel(); };
  const first = dlg.querySelector('input,select');
  if (first) setTimeout(() => { first.focus(); first.select && first.select(); }, 30);
  return close;
}

function ask(title, text, buttons) {
  return new Promise((resolve) => {
    const layer = $('#modalLayer');
    layer.innerHTML = '';
    modalOpen = true;
    const done = (i) => { layer.classList.remove('on'); layer.innerHTML = ''; modalOpen = false; document.removeEventListener('keydown', onKey, true); resolve(i); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); done(-1); } if (e.key === 'Enter') { e.preventDefault(); done(buttons.length - 1); } };
    document.addEventListener('keydown', onKey, true);
    layer.append(h('div', { class: 'dialog' }, h('header', {}, title), h('div', { class: 'body' }, text),
      h('footer', {}, buttons.map((b, i) => h('button', { class: 'btn' + (i === buttons.length - 1 ? ' primary' : ''), onclick: () => done(i) }, b)))));
    layer.classList.add('on');
  });
}

function numberDialog(title, label, def, min, max, cb) {
  const n = h('input', { type: 'number', value: def, min, max });
  modal(title, [field(label, n)], () => cb(Math.min(max, Math.max(min, Number(n.value) || def))));
}

// ------------------------------------------------------------------ colors
const PALETTE = ['#000000', '#3a3a3a', '#7a7a7a', '#b4b4b4', '#ffffff', '#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#00c7be',
  '#30b0c7', '#007aff', '#5856d6', '#af52de', '#ff2d55', '#a2845e', '#7f1d1d', '#14532d', '#1e3a8a', '#f5d0c5'];

function setColor(which, hex) {
  S[which] = hex;
  if (which === 'fg') { S.recentColors = [hex, ...S.recentColors.filter((c) => c !== hex)].slice(0, 10); }
  renderColor();
  const tt = tools.find((x) => x.id === 'text');
  if (which === 'fg' && tt && tt.editing) tt.restyle();
}

const colorInput = h('input', { type: 'color', style: 'position:absolute;opacity:0;pointer-events:none;width:0;height:0' });
document.body.append(colorInput);
function pickColor(which) {
  colorInput.value = S[which];
  colorInput.oninput = () => setColor(which, colorInput.value);
  colorInput.click();
}

function renderColor() {
  const p = $('#colorPanel');
  p.innerHTML = '';
  const hex = h('input', { type: 'text', value: S.fg, maxlength: 7, onchange: (e) => { const v = e.target.value.trim(); if (/^#?[0-9a-f]{6}$/i.test(v)) setColor('fg', v.startsWith('#') ? v : '#' + v); } });
  p.append(
    h('h4', {}, t('Color'), h('span', { class: 'acts' },
      h('button', { class: 'icon-btn', title: t('Swap colors (X)'), html: icon('arrow-left-right'), onclick: swapColors }))),
    h('div', { class: 'color-body' },
      h('div', { class: 'color-big' },
        h('div', { class: 'sw fg', style: `background:${S.fg}`, title: t('Foreground color'), onclick: () => pickColor('fg') }),
        h('div', { class: 'sw bgc', style: `background:${S.bg}`, title: t('Background color'), onclick: () => pickColor('bg') })),
      h('div', { class: 'color-right' },
        h('div', { class: 'hexrow' }, hex),
        h('div', { class: 'palette' }, [...PALETTE, ...S.recentColors.filter((c) => !PALETTE.includes(c))].slice(0, 30).map((c) =>
          h('div', { style: `background:${c}`, title: c, onclick: (e) => setColor(e.altKey ? 'bg' : 'fg', c), oncontextmenu: (e) => { e.preventDefault(); setColor('bg', c); } }))))));
  const sw = $('#toolbar .swatches');
  if (sw) { sw.querySelector('.fg').style.background = S.fg; sw.querySelector('.bgc').style.background = S.bg; }
}
function swapColors() { const f = S.fg; S.fg = S.bg; S.bg = f; renderColor(); }

// ------------------------------------------------------------------ toolbar
const TOOL_GROUPS = [['move'], ['marquee', 'ellipse', 'lasso', 'wand'], ['crop', 'eyedropper'], ['brush', 'pencil', 'eraser', 'clone', 'bucket', 'gradient'], ['blurtool', 'sharpentool', 'dodge', 'burn', 'sponge'], ['text', 'shape'], ['hand', 'zoom']];

function renderToolbar() {
  const tb = $('#toolbar');
  tb.innerHTML = '';
  TOOL_GROUPS.forEach((g, gi) => {
    if (gi) tb.append(h('div', { class: 'gap' }));
    for (const id of g) {
      const tl = tools.find((x) => x.id === id);
      tb.append(h('button', { class: 'tool' + (tool === tl ? ' on' : ''), title: `${t(tl.name)} (${tl.key.toUpperCase()})`, html: icon(tl.icon), onclick: () => selectTool(tl) }));
    }
  });
  tb.append(h('div', { class: 'swatches' },
    h('div', { class: 'sw fg', style: `background:${S.fg}`, onclick: () => pickColor('fg'), title: t('Foreground color') }),
    h('div', { class: 'sw bgc', style: `background:${S.bg}`, onclick: () => pickColor('bg'), title: t('Background color') }),
    h('div', { class: 'swap', title: t('Swap colors (X)'), onclick: swapColors }, '⇄')));
}

function selectTool(tl) {
  if (transform && transform.apply) transform.apply();
  if (tool && tool !== tl) { if (tool.deactivate) tool.deactivate(); if (tool.cancel) tool.cancel(); }
  tool = tl;
  if (tool.activate && doc()) tool.activate();
  setCursor(tool.cursor);
  renderToolbar();
  renderOptions();
  requestRender();
}

// ------------------------------------------------------------------ options bar
function optSlider(label, get, set, min, max, step = 1, fmt = (v) => v) {
  const val = h('span', { class: 'val' }, fmt(get()));
  const r = h('input', { type: 'range', min, max, step, value: get(), oninput: (e) => { set(Number(e.target.value)); val.textContent = fmt(get()); requestRender(); } });
  return h('label', { class: 'opt' }, label, r, val);
}
function optCheck(label, key, after) {
  return h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: S[key], onchange: (e) => { S[key] = e.target.checked; after && after(); } }), label);
}
function seg(items, key, after) {
  return h('div', { class: 'seg' }, items.map(([v, ic, title]) => h('button', { class: S[key] === v ? 'on' : '', title, html: ic ? icon(ic) : '', onclick: () => { S[key] = v; renderOptions(); after && after(); } }, ic ? null : title)));
}

function renderOptions() {
  const bar = $('#optionsbar');
  bar.innerHTML = '';
  const at = activeTool();
  if (!at) return;
  bar.append(h('div', { class: 'tool-name', html: (at.icon ? icon(at.icon) : '') + `<span>${t(at.name || '')}</span>` }));
  if (!at.options) return;
  const tt = () => tools.find((x) => x.id === 'text');
  for (const o of at.options()) {
    switch (o) {
      case 'size': bar.append(optSlider(t('Size'), () => S.brush.size, (v) => (S.brush.size = v), 1, 500, 1, (v) => v + ' px')); break;
      case 'hardness': bar.append(optSlider(t('Hardness'), () => Math.round(S.brush.hardness * 100), (v) => (S.brush.hardness = v / 100), 0, 100, 1, (v) => v + '%')); break;
      case 'opacity': bar.append(optSlider(t('Opacity'), () => Math.round(S.brush.opacity * 100), (v) => (S.brush.opacity = v / 100), 1, 100, 1, (v) => v + '%')); break;
      case 'strength': bar.append(optSlider(t('Strength'), () => Math.round(S.retouchStrength * 100), (v) => (S.retouchStrength = v / 100), 1, 100, 1, (v) => v + '%')); break;
      case 'cloneHint': bar.append(h('span', { class: 'opt' }, t('Alt-click to choose the source'))); break;
      case 'selMode': bar.append(seg([['replace', 'square', t('New selection')], ['add', 'square-plus', t('Add (Shift)')], ['subtract', 'square-minus', t('Subtract (Alt)')], ['intersect', 'blend', t('Intersect')]], 'selMode')); break;
      case 'feather': bar.append(optSlider(t('Feather'), () => S.feather, (v) => (S.feather = v), 0, 100, 1, (v) => v + ' px')); break;
      case 'tolerance': bar.append(optSlider(t('Tolerance'), () => S.tolerance, (v) => (S.tolerance = v), 0, 100)); break;
      case 'contiguous': bar.append(optCheck(t('Contiguous'), 'contiguous')); break;
      case 'sampleAll': bar.append(optCheck(t('Sample all layers'), 'sampleAll')); break;
      case 'autoSelect': bar.append(optCheck(t('Auto-select layer'), 'autoSelect')); break;
      case 'gradientType': bar.append(seg([['linear', null, t('Linear')], ['radial', null, t('Radial')]], 'gradientType'), optCheck(t('To transparent'), 'gradientToTransparent')); break;
      case 'shapeType': bar.append(seg([['rect', 'square', t('Rectangle')], ['rounded', 'rectangle-horizontal', t('Rounded rectangle')], ['ellipse', 'circle', t('Ellipse')], ['triangle', 'triangle', t('Triangle')], ['star', 'star', t('Star')], ['line', 'minus', t('Line')]], 'shapeType')); break;
      case 'shapeFill': bar.append(h('label', { class: 'opt' }, t('Style'), h('select', { onchange: (e) => (S.shapeFill = e.target.value) },
        [['fill', t('Fill (foreground)')], ['stroke', t('Outline (foreground)')], ['both', t('Fill + background outline')]].map(([v, l]) => h('option', { value: v, selected: S.shapeFill === v }, l))))); break;
      case 'strokeWidth': bar.append(optSlider(t('Line width'), () => S.strokeWidth, (v) => (S.strokeWidth = v), 1, 100, 1, (v) => v + ' px')); break;
      case 'font': bar.append(h('select', { onchange: (e) => { S.font = e.target.value; tt().restyle(); } }, FONTS.map((f) => h('option', { value: f, selected: S.font === f, style: `font-family:'${f}'` }, f)))); break;
      case 'fontSize': bar.append(h('label', { class: 'opt' }, t('Size'), h('input', { type: 'number', min: 4, max: 2000, value: S.fontSize, oninput: (e) => { S.fontSize = clampInt(e.target.value, 4, 2000); tt().restyle(); } }), 'px')); break;
      case 'bold': bar.append(h('div', { class: 'seg' },
        h('button', { class: S.bold ? 'on' : '', html: icon('bold'), title: t('Bold'), onclick: () => { S.bold = !S.bold; renderOptions(); tt().restyle(); } }),
        h('button', { class: S.italic ? 'on' : '', html: icon('italic'), title: t('Italic'), onclick: () => { S.italic = !S.italic; renderOptions(); tt().restyle(); } }))); break;
      case 'align': bar.append(seg([['left', 'align-left', t('Left')], ['center', 'align-center', t('Center')], ['right', 'align-right', t('Right')]], 'align', () => tt().restyle())); break;
      case 'cropApply': bar.append(h('button', { class: 'btn primary', html: icon('check') + t('Crop'), onclick: () => at.apply() }), h('button', { class: 'btn', onclick: () => { at.activate(); requestRender(); } }, t('Reset')), h('span', { class: 'opt' }, t('Drag to choose the area, then press Enter'))); break;
      case 'transformApply': bar.append(h('button', { class: 'btn primary', html: icon('check') + t('Apply'), onclick: () => at.apply() }), h('button', { class: 'btn', onclick: () => at.cancelMode() }, t('Cancel')), h('span', { class: 'opt' }, t('Drag corners to resize (Shift: free), outside to rotate, inside to move'))); break;
      case 'fit': bar.append(h('button', { class: 'btn', onclick: () => view.fit() }, t('Fit on Screen')), h('button', { class: 'btn', onclick: () => view.actual() }, '100%')); break;
    }
  }
}

// ------------------------------------------------------------------ layers panel
let dragLayer = null;
function renderLayers() {
  const p = $('#layersPanel');
  p.innerHTML = '';
  const d = doc();
  p.append(h('h4', {}, t('Layers')));
  if (!d) return;
  const l = d.active;
  const blend = h('select', { onchange: (e) => { d.push(t('Blend Mode')); l.blend = e.target.value; d.touch(); refreshAll(); } },
    BLEND_MODES.map(([v, n]) => h('option', { value: v, selected: l && l.blend === v }, t(n))));
  const opv = h('span', { class: 'val' }, l ? Math.round(l.opacity * 100) + '%' : '');
  let opPushed = false;
  const op = h('input', { type: 'range', min: 0, max: 100, value: l ? Math.round(l.opacity * 100) : 100,
    oninput: (e) => { if (!opPushed) { d.push(t('Opacity')); opPushed = true; } l.opacity = e.target.value / 100; opv.textContent = e.target.value + '%'; d.touch(); requestRender(); },
    onchange: () => { opPushed = false; renderHistory(); } });
  p.append(h('div', { class: 'layer-props' }, blend, op, opv));
  const list = h('div', { class: 'layers' });
  for (let i = d.layers.length - 1; i >= 0; i--) {
    const ly = d.layers[i];
    const thumb = makeThumb(ly, d);
    thumb.title = t('Ctrl-click to select the layer pixels');
    const row = h('div', { class: 'layer' + (ly.id === d.activeId ? ' on' : ''), draggable: 'true' },
      h('button', { class: 'eye' + (ly.visible ? '' : ' off'), html: icon(ly.visible ? 'eye' : 'eye-off'), title: t('Show/hide'), onclick: (e) => { e.stopPropagation(); d.push(t('Visibility')); ly.visible = !ly.visible; d.touch(); refreshAll(); } }),
      thumb,
      h('div', { class: 'lname' }, ly.name),
      ly.text ? h('span', { class: 'badge', html: icon('type'), title: t('Text layer') }) : null,
      ly.locked ? h('span', { class: 'badge', html: icon('lock'), title: t('Locked') }) : null);
    row.addEventListener('click', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.target === thumb) { ops.selectLayerPixels(ly); return; }
      commitText();
      d.activeId = ly.id;
      refreshAll();
    });
    row.addEventListener('dblclick', (e) => {
      if (e.target.closest('.eye')) return;
      const nameEl = row.querySelector('.lname');
      const inp = h('input', { type: 'text', value: ly.name });
      nameEl.innerHTML = '';
      nameEl.append(inp);
      inp.focus(); inp.select();
      const done = () => { if (inp.value.trim() && inp.value !== ly.name) { d.push(t('Rename Layer')); ly.name = inp.value.trim(); } refreshAll(); };
      inp.addEventListener('blur', done);
      inp.addEventListener('keydown', (ev) => { ev.stopPropagation(); if (ev.key === 'Enter') inp.blur(); if (ev.key === 'Escape') { inp.value = ly.name; inp.blur(); } });
    });
    row.addEventListener('contextmenu', (e) => { e.preventDefault(); d.activeId = ly.id; refreshAll(); layerMenu(e.clientX, e.clientY); });
    row.addEventListener('dragstart', (e) => { dragLayer = ly; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-prism-layer', String(ly.id)); });
    row.addEventListener('dragover', (e) => {
      if (!dragLayer) return;
      e.preventDefault();
      const above = e.offsetY < row.offsetHeight / 2;
      row.classList.toggle('drop-above', above);
      row.classList.toggle('drop-below', !above);
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop-above', 'drop-below'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      row.classList.remove('drop-above', 'drop-below');
      if (!dragLayer || dragLayer === ly) return;
      const above = e.offsetY < row.offsetHeight / 2;
      d.push(t('Arrange Layer'));
      d.layers = d.layers.filter((x) => x !== dragLayer);
      let j = d.layers.indexOf(ly);
      d.layers.splice(above ? j + 1 : j, 0, dragLayer);
      dragLayer = null;
      d.touch();
      refreshAll();
    });
    row.addEventListener('dragend', () => { dragLayer = null; });
    list.append(row);
  }
  p.append(list);
  p.append(h('div', { class: 'panel-foot' },
    h('button', { class: 'icon-btn', html: icon(l && l.locked ? 'lock' : 'lock-open'), title: t('Lock layer'), onclick: () => { if (!l) return; d.push(t('Lock')); l.locked = !l.locked; refreshAll(); } }),
    h('button', { class: 'icon-btn', html: icon('merge'), title: t('Merge Down'), onclick: () => ops.mergeDown() }),
    h('button', { class: 'icon-btn', html: icon('arrow-up'), title: t('Move up'), onclick: () => ops.arrange('up') }),
    h('button', { class: 'icon-btn', html: icon('arrow-down'), title: t('Move down'), onclick: () => ops.arrange('down') }),
    h('button', { class: 'icon-btn', html: icon('copy'), title: t('Duplicate Layer'), onclick: () => ops.duplicateLayer() }),
    h('button', { class: 'icon-btn', html: icon('plus'), title: t('New Layer'), onclick: () => ops.newLayer() }),
    h('button', { class: 'icon-btn', html: icon('trash-2'), title: t('Delete Layer'), onclick: () => ops.deleteLayer() })));
}

const thumbCache = new WeakMap();
function makeThumb(ly, d) {
  const c = makeCanvas(80, 60);
  const key = ly.canvas;
  let src = thumbCache.get(key);
  if (!src) {
    src = makeCanvas(80, 60);
    const x = src.getContext('2d');
    const s = Math.min(80 / d.width, 60 / d.height);
    x.imageSmoothingQuality = 'high';
    x.drawImage(ly.canvas, (80 - d.width * s) / 2, (60 - d.height * s) / 2, d.width * s, d.height * s);
    thumbCache.set(key, src);
  }
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}

function layerMenu(x, y) {
  showMenu([
    { label: t('New Layer'), key: 'shift+ctrl+n', action: ops.newLayer },
    { label: t('Duplicate Layer'), action: ops.duplicateLayer },
    { label: t('Delete Layer'), action: ops.deleteLayer },
    '-',
    { label: t('Merge Down'), key: 'ctrl+e', action: ops.mergeDown },
    { label: t('Flatten Image'), action: ops.flatten },
    { label: t('Rasterize Text'), action: ops.rasterize, enabled: () => doc() && doc().active && !!doc().active.text },
    '-',
    { label: t('Select Layer Pixels'), action: () => ops.selectLayerPixels() },
    { label: t('Free Transform'), key: 'ctrl+t', action: ops.freeTransform },
  ], x, y);
}

// ------------------------------------------------------------------ history panel
function renderHistory() {
  const p = $('#historyPanel');
  p.innerHTML = '';
  p.append(h('h4', {}, t('History'), h('span', { class: 'acts' },
    h('button', { class: 'icon-btn', html: icon('undo-2'), title: t('Undo'), onclick: ops.undo }),
    h('button', { class: 'icon-btn', html: icon('redo-2'), title: t('Redo'), onclick: ops.redo }))));
  const d = doc();
  const list = h('div', { class: 'history' });
  if (d) {
    const all = [t('Open'), ...d.history.map((x) => x.label)];
    const nowIdx = d.history.length;
    const future = d.future.slice().reverse().map((x) => x.label);
    all.forEach((label, i) => list.append(h('div', { class: i === nowIdx ? 'on' : '', onclick: () => jumpHistory(i) }, label)));
    future.forEach((label, i) => list.append(h('div', { class: 'future', onclick: () => jumpHistory(nowIdx + i + 1) }, label)));
  }
  p.append(list);
  setTimeout(() => { const on = list.querySelector('.on'); if (on) on.scrollIntoView({ block: 'nearest' }); }, 0);
}
function jumpHistory(i) {
  const d = doc();
  while (d.history.length > i) if (!d.undo()) break;
  while (d.history.length < i) if (!d.redo()) break;
  refreshAll();
}

// ------------------------------------------------------------------ tabs, status, home
function renderTabs() {
  const tabs = $('#tabs');
  tabs.innerHTML = '';
  docs.forEach((d, i) => tabs.append(h('div', { class: 'tab' + (i === cur ? ' on' : ''), onclick: () => switchDoc(i) },
    `${d.name}${d.dirty ? ' •' : ''}`,
    h('button', { class: 'x', html: icon('x'), onclick: (e) => { e.stopPropagation(); closeDoc(i); } }))));
}

function updateStatus() {
  const d = doc();
  $('#zoomInput').value = d ? Math.round(d.zoom * 100) + '%' : '';
  $('#docInfo').textContent = d ? `${d.width} × ${d.height} px · ${d.layers.length} ${t(d.layers.length === 1 ? 'layer' : 'layers')}` : '';
  const title = d ? `${d.name}${d.dirty ? ' •' : ''} · Prism` : 'Prism';
  $('#docTitle').textContent = d ? `${d.name} @ ${Math.round(d.zoom * 100)}%` : '';
  host.setTitle(title);
}
$('#zoomInput').addEventListener('change', (e) => { const v = parseFloat(e.target.value); if (v > 0) view.setZoom(v / 100); e.target.blur(); });
$('#zoomInput').addEventListener('keydown', (e) => e.stopPropagation());

async function refreshRecent() { try { recentList = await host.recent(); } catch { recentList = []; } }

async function renderHome() {
  const home = $('#home');
  home.hidden = docs.length > 0;
  if (docs.length) return;
  const recent = await host.recent();
  const presets = [['HD', 1920, 1080], ['Square', 1080, 1080], ['Story', 1080, 1920], ['A4', 2480, 3508], ['YouTube thumbnail', 1280, 720], ['4K', 3840, 2160]];
  home.innerHTML = '';
  home.append(h('div', { class: 'home-card' },
    h('h1', {}, h('img', { src: '../assets/icon.png' }), 'Prism'),
    h('p', { class: 'sub' }, t('A free photo editor. Open a picture or start a new image.')),
    h('div', { class: 'home-actions' },
      h('button', { class: 'btn primary', html: icon('file-plus') + t('New Image…'), onclick: newDocDialog }),
      h('button', { class: 'btn', html: icon('folder-open') + t('Open…'), onclick: openFiles })),
    h('div', { class: 'home-grid' }, presets.map(([n, w, hh]) => {
      const s = 56 / Math.max(w, hh);
      return h('div', { class: 'preset', onclick: () => addDoc(new Doc(w, hh, t(n), '#ffffff')) },
        h('div', { class: 'shape' }, h('div', { style: `width:${w * s}px;height:${hh * s}px` })),
        h('b', {}, t(n)), h('span', {}, `${w} × ${hh}`));
    })),
    recent.length ? h('h3', {}, t('Recent')) : null,
    recent.length ? h('div', { class: 'recent' }, recent.map((p) => h('button', { onclick: () => openPath(p) }, p.split(/[\\/]/).pop(), h('small', {}, p)))) : null,
    h('h3', {}, t('Tip')),
    h('p', { class: 'sub' }, t('Drop pictures here to open them, or paste a picture with ') + MOD + 'V.')));
}

function refreshAll() {
  renderTabs();
  renderLayers();
  renderHistory();
  renderHome();
  updateStatus();
  requestRender();
}

// ------------------------------------------------------------------ menus
const k = (s) => s; // shortcut strings like 'ctrl+shift+s'
const MENUS = () => [
  [t('File'), [
    { label: t('New…'), key: 'ctrl+n', action: newDocDialog },
    { label: t('Open…'), key: 'ctrl+o', action: openFiles },
    { label: t('Open Recent'), sub: recentList.length ? [...recentList.slice(0, 12).map((p) => ({ label: p.split(/[\\/]/).pop(), action: () => openPath(p) })), '-', { label: t('Clear Recent'), action: async () => { await host.setSettings({ recent: [] }); refreshRecent(); } }] : [{ label: t('No recent files'), enabled: () => false }] },
    { label: t('Place Image as Layer…'), action: placeImage, enabled: () => !!doc() },
    '-',
    { label: t('Save'), key: 'ctrl+s', action: () => saveDoc(), enabled: () => !!doc() },
    { label: t('Save As…'), key: 'ctrl+shift+s', action: () => saveDoc(doc(), true), enabled: () => !!doc() },
    { label: t('Export as PNG / JPEG / WebP…'), key: 'ctrl+alt+shift+s', action: exportDialog, enabled: () => !!doc() },
    '-',
    { label: t('Close'), key: 'ctrl+w', action: () => closeDoc(cur), enabled: () => !!doc() },
  ]],
  [t('Edit'), [
    { label: t('Undo'), key: 'ctrl+z', action: ops.undo, enabled: () => doc() && doc().history.length },
    { label: t('Redo'), key: 'ctrl+shift+z', action: ops.redo, enabled: () => doc() && doc().future.length },
    '-',
    { label: t('Cut'), key: 'ctrl+x', action: ops.cut, enabled: () => !!doc() },
    { label: t('Copy'), key: 'ctrl+c', action: () => ops.copy(), enabled: () => !!doc() },
    { label: t('Copy Merged'), key: 'ctrl+shift+c', action: () => ops.copy(true), enabled: () => !!doc() },
    { label: t('Paste'), key: 'ctrl+v', action: () => ops.paste(false), menuOnly: true },
    { label: t('Paste in Place'), key: 'ctrl+shift+v', action: () => ops.paste(true) },
    { label: t('Clear'), key: 'delete', action: () => ops.clear(), enabled: () => !!doc() },
    '-',
    { label: t('Fill with Foreground'), key: 'alt+backspace', action: () => ops.fill(S.fg), enabled: () => !!doc() },
    { label: t('Fill with Background'), key: 'ctrl+backspace', action: () => ops.fill(S.bg), enabled: () => !!doc() },
    { label: t('Stroke Selection…'), action: ops.stroke, enabled: () => doc() && doc().selection },
    '-',
    { label: t('Free Transform'), key: 'ctrl+t', action: ops.freeTransform, enabled: () => !!doc() },
    { label: t('Flip Layer Horizontal'), action: () => ops.flipLayer('h'), enabled: () => !!doc() },
    { label: t('Flip Layer Vertical'), action: () => ops.flipLayer('v'), enabled: () => !!doc() },
    '-',
    { label: t('Language'), sub: [
      { label: 'Auto', check: () => langPref === 'auto', action: () => changeLang('auto') },
      { label: 'English', check: () => langPref === 'en', action: () => changeLang('en') },
      { label: 'Lietuvių', check: () => langPref === 'lt', action: () => changeLang('lt') },
    ] },
  ]],
  [t('Image'), [
    { label: t('Adjustments'), sub: ADJUSTMENTS.map((f) => ({ label: t(f.name), key: f.key, action: () => runFilter(f), enabled: () => !!doc() })) },
    '-',
    { label: t('Image Size…'), key: 'ctrl+alt+i', action: ops.imageSize, enabled: () => !!doc() },
    { label: t('Canvas Size…'), key: 'ctrl+alt+c', action: ops.canvasSize, enabled: () => !!doc() },
    { label: t('Rotate 90° Clockwise'), action: () => ops.rotateImage(90), enabled: () => !!doc() },
    { label: t('Rotate 90° Counter Clockwise'), action: () => ops.rotateImage(-90), enabled: () => !!doc() },
    { label: t('Rotate 180°'), action: () => ops.rotateImage(180), enabled: () => !!doc() },
    { label: t('Flip Canvas Horizontal'), action: () => ops.flipImage('h'), enabled: () => !!doc() },
    { label: t('Flip Canvas Vertical'), action: () => ops.flipImage('v'), enabled: () => !!doc() },
    '-',
    { label: t('Crop to Selection'), action: ops.cropToSelection, enabled: () => doc() && doc().selection },
    { label: t('Trim Transparent Pixels'), action: ops.trim, enabled: () => !!doc() },
  ]],
  [t('Layer'), [
    { label: t('New Layer'), key: 'ctrl+shift+n', action: ops.newLayer, enabled: () => !!doc() },
    { label: t('Duplicate Layer'), action: ops.duplicateLayer, enabled: () => !!doc() },
    { label: t('Layer via Copy'), key: 'ctrl+j', action: ops.layerViaCopy, enabled: () => !!doc() },
    { label: t('Delete Layer'), action: ops.deleteLayer, enabled: () => !!doc() },
    '-',
    { label: t('Bring to Front'), key: 'ctrl+shift+]', action: () => ops.arrange('top'), enabled: () => !!doc() },
    { label: t('Bring Forward'), key: 'ctrl+]', action: () => ops.arrange('up'), enabled: () => !!doc() },
    { label: t('Send Backward'), key: 'ctrl+[', action: () => ops.arrange('down'), enabled: () => !!doc() },
    { label: t('Send to Back'), key: 'ctrl+shift+[', action: () => ops.arrange('bottom'), enabled: () => !!doc() },
    '-',
    { label: t('Layer Style'), sub: LAYER_STYLES.map((f) => ({ label: t(f.name), action: () => { STYLE_CTX.color = S.fg; runFilter(f); }, enabled: () => !!doc() })) },
    '-',
    { label: t('Merge Down'), key: 'ctrl+e', action: ops.mergeDown, enabled: () => !!doc() },
    { label: t('Merge Visible'), key: 'ctrl+shift+e', action: ops.mergeVisible, enabled: () => !!doc() },
    { label: t('Flatten Image'), action: ops.flatten, enabled: () => !!doc() },
    { label: t('Rasterize Text'), action: ops.rasterize, enabled: () => doc() && doc().active && !!doc().active.text },
  ]],
  [t('Select'), [
    { label: t('All'), key: 'ctrl+a', action: ops.selectAll, enabled: () => !!doc() },
    { label: t('Deselect'), key: 'ctrl+d', action: ops.deselect, enabled: () => doc() && doc().selection },
    { label: t('Inverse'), key: 'ctrl+shift+i', action: ops.invertSel, enabled: () => !!doc() },
    { label: t('Select Layer Pixels'), action: () => ops.selectLayerPixels(), enabled: () => !!doc() },
    '-',
    { label: t('Feather…'), key: 'shift+f6', action: () => ops.modifySel('feather'), enabled: () => doc() && doc().selection },
    { label: t('Expand…'), action: () => ops.modifySel('expand'), enabled: () => doc() && doc().selection },
    { label: t('Contract…'), action: () => ops.modifySel('contract'), enabled: () => doc() && doc().selection },
  ]],
  [t('Filter'), [
    { label: lastFilter ? t('Last Filter') + ': ' + t(lastFilter.f.name.replace('…', '')) : t('Last Filter'), key: 'ctrl+f', action: () => lastFilter && runFilter(lastFilter.f, true), enabled: () => doc() && lastFilter },
    '-',
    ...FILTERS.map((f) => ({ label: t(f.name), action: () => runFilter(f), enabled: () => !!doc() })),
  ]],
  [t('View'), [
    { label: t('Zoom In'), key: 'ctrl+=', action: () => view.zoomAt(1.25), enabled: () => !!doc() },
    { label: t('Zoom Out'), key: 'ctrl+-', action: () => view.zoomAt(0.8), enabled: () => !!doc() },
    { label: t('Fit on Screen'), key: 'ctrl+0', action: () => view.fit(), enabled: () => !!doc() },
    { label: t('Actual Pixels'), key: 'ctrl+1', action: () => view.actual(), enabled: () => !!doc() },
    '-',
    { label: t('Show Grid'), key: "ctrl+'", check: () => S.grid.on, action: () => setGrid({ on: !S.grid.on }) },
    { label: t('Grid Size'), sub: [10, 25, 50, 100, 200].map((n) => ({ label: n + ' px', check: () => S.grid.size === n, action: () => setGrid({ size: n, on: true }) })) },
  ]],
  [t('Help'), [
    { label: t('Keyboard Shortcuts'), action: shortcutsDialog },
    { label: t('Prism on GitHub'), action: () => host.openExternal('https://github.com/Vakajank-cy/prism') },
    { label: t('Check for Updates…'), action: () => host.checkUpdates() },
    { label: t('About Prism'), action: aboutDialog },
  ]],
];

function keyLabel(key) {
  if (!key) return '';
  return key.split('+').map((p) => ({ ctrl: isMac ? '⌘' : 'Ctrl', shift: isMac ? '⇧' : 'Shift', alt: isMac ? '⌥' : 'Alt', delete: 'Del', backspace: isMac ? '⌫' : 'Backspace' }[p] || p.toUpperCase())).join(isMac ? '' : '+');
}

let openMenuIdx = -1;
function renderMenubar() {
  const nav = $('#menus');
  nav.innerHTML = '';
  MENUS().forEach(([name, items], i) => {
    const b = h('button', { class: openMenuIdx === i ? 'open' : '' }, name);
    b.addEventListener('mousedown', (e) => { e.preventDefault(); if (openMenuIdx === i) closeMenus(); else openTopMenu(i, b); });
    b.addEventListener('mouseenter', () => { if (openMenuIdx >= 0 && openMenuIdx !== i) openTopMenu(i, b); });
    nav.append(b);
  });
}
function openTopMenu(i, btn) {
  commitText();
  openMenuIdx = i;
  const r = btn.getBoundingClientRect();
  showMenu(MENUS()[i][1], r.left, r.bottom + 2);
  renderMenubar();
}
function closeMenus() { $('#menuLayer').innerHTML = ''; openMenuIdx = -1; renderMenubar(); }

function showMenu(items, x, y, level = 0) {
  const layer = $('#menuLayer');
  if (level === 0) layer.innerHTML = '';
  [...layer.querySelectorAll('.menu')].filter((m) => Number(m.dataset.level) >= level).forEach((m) => m.remove());
  const m = h('div', { class: 'menu', 'data-level': level });
  for (const it of items) {
    if (it === '-') { m.append(h('div', { class: 'sep' })); continue; }
    const enabled = it.enabled ? !!it.enabled() : true;
    const row = h('div', { class: 'item' + (enabled ? '' : ' disabled') + (it.sub ? ' sub' : '') },
      it.check ? h('span', { class: 'chk' }, it.check() ? '✓' : '') : null,
      h('span', {}, it.label),
      it.key ? h('span', { class: 'key' }, keyLabel(it.key)) : null);
    row.addEventListener('mouseenter', () => {
      [...layer.querySelectorAll('.menu')].filter((mm) => Number(mm.dataset.level) > level).forEach((mm) => mm.remove());
      if (it.sub) { const r = row.getBoundingClientRect(); showMenu(it.sub, r.right - 2, r.top - 5, level + 1); }
    });
    row.addEventListener('click', () => { if (it.sub) return; closeMenus(); if (it.action) it.action(); });
    m.append(row);
  }
  layer.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, window.innerWidth - r.width - 6) + 'px';
  m.style.top = Math.min(y, window.innerHeight - r.height - 6) + 'px';
}
document.addEventListener('mousedown', (e) => { if (!e.target.closest('.menu') && !e.target.closest('#menus')) { if ($('#menuLayer').children.length) closeMenus(); } });

function placeImage() {
  host.openImageDialog().then(async (f) => {
    if (!f) return;
    const d = doc();
    try {
      const src = /\.psd$/i.test(f.name) ? (await IO.openBytes(f.data, f.name)).composite() : await IO.imageFromBytes(f.data, f.name);
      d.push(t('Place Image'));
      const l = d.addLayer(IO.baseName(f.name));
      const s = Math.min(1, d.width / src.width, d.height / src.height);
      const w = src.width * s, hh = src.height * s;
      l.ctx.imageSmoothingQuality = 'high';
      l.ctx.drawImage(src, (d.width - w) / 2, (d.height - hh) / 2, w, hh);
      d.touch();
      refreshAll();
      ops.freeTransform();
    } catch (e) { toast(t('Could not open the file: ') + e.message); }
  });
}

function shortcutsDialog() {
  const rows = [
    ['V', t('Move')], ['M', t('Marquee')], ['L', t('Lasso')], ['W', t('Magic Wand')], ['C', t('Crop')], ['I', t('Eyedropper')],
    ['B', t('Brush')], ['N', t('Pencil')], ['E', t('Eraser')], ['S', t('Clone Stamp')], ['G', t('Paint Bucket / Gradient')], ['T', t('Text')], ['U', t('Shape')],
    ['H / Space', t('Hand')], ['Z', t('Zoom')], ['[ ]', t('Brush size')], ['X', t('Swap colors')], ['D', t('Default colors')],
    [keyLabel('ctrl+t'), t('Free Transform')], [keyLabel('ctrl+j'), t('Layer via Copy')], [keyLabel('ctrl+d'), t('Deselect')],
    [t('Shift / Alt + drag'), t('Add to / subtract from selection')], [t('Alt + wheel'), t('Zoom')],
  ];
  modal(t('Keyboard Shortcuts'), [h('div', { class: 'kbd-list' }, rows.flatMap(([kk, l]) => [h('span', {}, l), h('kbd', {}, kk)]))], null, { cancel: t('Close') });
}

async function aboutDialog() {
  const s = await host.getSettings();
  modal(t('About Prism'), [
    h('div', { style: 'display:flex;gap:14px;align-items:center' }, h('img', { src: '../assets/icon.png', style: 'width:56px;height:56px;border-radius:12px' }),
      h('div', {}, h('b', { style: 'font-size:16px' }, 'Prism ' + s.version), h('div', { style: 'color:var(--muted)' }, t('A free, open-source photo editor.')))),
    h('div', { style: 'color:var(--muted)' }, '© 2026 Vakaris Jonas Jankauskas · MIT License'),
  ], null, { cancel: t('Close') });
}

// ------------------------------------------------------------------ keyboard
function shortcutOf(e) {
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push('ctrl');
  if (e.altKey) parts.push('alt');
  if (e.shiftKey) parts.push('shift');
  let key = e.key.toLowerCase();
  if (e.code && e.code.startsWith('Key')) key = e.code.slice(3).toLowerCase();
  if (e.code && e.code.startsWith('Digit')) key = e.code.slice(5);
  if (key === '+') key = '=';
  if (e.code === 'Equal') key = '=';
  if (e.code === 'Minus') key = '-';
  if (e.code === 'BracketLeft') key = '[';
  if (e.code === 'BracketRight') key = ']';
  parts.push(key);
  return parts.join('+');
}

function allMenuItems(items = MENUS().flatMap((m) => m[1])) {
  return items.flatMap((it) => (it === '-' ? [] : it.sub ? allMenuItems(it.sub) : [it]));
}

document.addEventListener('keydown', (e) => {
  if (modalOpen) return;
  const tag = e.target.tagName;
  if ((tag === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox') || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (e.code === 'Space' && !e.repeat && doc()) { spaceHand = true; setCursor('grab'); e.preventDefault(); requestRender(); return; }
  const at = activeTool();
  if (at && at.key && typeof at.key === 'function' && !e.ctrlKey && !e.metaKey && at.key(e)) { e.preventDefault(); return; }
  if (e.key === 'Escape') {
    if ($('#menuLayer').children.length) return closeMenus();
    if (at && at.cancel) at.cancel();
    return;
  }
  const sc = shortcutOf(e);
  if (sc === 'ctrl+v') return; // handled by the paste event so pictures from other apps work
  const item = allMenuItems().find((it) => it.key === sc || (sc === 'backspace' && it.key === 'delete') || (sc === 'ctrl+shift+=' && it.key === 'ctrl+='));
  if (item) {
    e.preventDefault();
    if (!item.enabled || item.enabled()) item.action();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const ch = e.key.toLowerCase();
  if (ch === 'x') return swapColors();
  if (ch === 'd') { S.fg = '#000000'; S.bg = '#ffffff'; renderColor(); return; }
  if (ch === '[' || ch === ']') {
    const f = ch === ']' ? 1.15 : 1 / 1.15;
    S.brush.size = Math.max(1, Math.min(500, Math.round(S.brush.size * f + (ch === ']' ? 1 : -1))));
    renderOptions(); requestRender(); return;
  }
  // tool keys; pressing again cycles through tools that share the key
  const matches = tools.filter((x) => x.key === ch);
  if (matches.length) {
    const i = matches.indexOf(tool);
    selectTool(matches[(i + 1) % matches.length]);
  }
});
document.addEventListener('keyup', (e) => {
  if (e.code === 'Space') { spaceHand = false; setCursor((activeTool() || {}).cursor || 'default'); requestRender(); }
});

// paste from other apps and from Prism
document.addEventListener('paste', async (e) => {
  if (modalOpen) return;
  const tag = e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  const file = [...(e.clipboardData ? e.clipboardData.items : [])].find((i) => i.type.startsWith('image/'));
  e.preventDefault();
  if (file) {
    const blob = file.getAsFile();
    const bmp = await createImageBitmap(blob);
    const c = makeCanvas(bmp.width, bmp.height);
    c.getContext('2d').drawImage(bmp, 0, 0);
    if (clipboard && clipboard.canvas.width === c.width && clipboard.canvas.height === c.height) return pasteCanvas(clipboard.canvas, null);
    return pasteCanvas(c, null);
  }
  if (clipboard) pasteCanvas(clipboard.canvas, null);
});

// drag and drop files
document.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); document.body.classList.add('dropping'); } });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
document.addEventListener('drop', async (e) => {
  document.body.classList.remove('dropping');
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  for (const f of e.dataTransfer.files) {
    const data = new Uint8Array(await f.arrayBuffer());
    if (doc() && e.shiftKey && !/\.(prism|psd)$/i.test(f.name)) {
      const img = await IO.imageFromBytes(data, f.name);
      pasteCanvas(img, null);
    } else await openFileData({ name: f.name, data, path: null });
  }
});

// ------------------------------------------------------------------ language & startup
let langPref = 'auto';
async function changeLang(l) {
  langPref = l;
  await host.setSettings({ language: l });
  const s = await host.getSettings();
  setLang(l === 'auto' ? (s.locale.toLowerCase().startsWith('lt') ? 'lt' : 'en') : l);
  document.documentElement.lang = getLang();
  renderAllChrome();
}
function renderAllChrome() {
  renderMenubar();
  renderToolbar();
  renderOptions();
  renderColor();
  refreshAll();
}

host.onOpenPath((p) => openPath(p));
host.onCloseRequest(async () => {
  for (let i = docs.length - 1; i >= 0; i--) {
    cur = i;
    refreshAll();
    if ((await closeDoc(i)) === false) return;
  }
  host.close();
});

(async function start() {
  const s = await host.getSettings();
  langPref = s.language || 'auto';
  setLang(langPref === 'auto' ? (s.locale.toLowerCase().startsWith('lt') ? 'lt' : 'en') : langPref);
  document.documentElement.lang = getLang();
  if (s.grid) Object.assign(S.grid, s.grid);
  refreshRecent();
  tools = createTools();
  tool = tools.find((x) => x.id === 'brush');
  renderAllChrome();
  setCursor(tool.cursor);
  resize();
  const st = await host.selftestArgs();
  if (st) runSelfTest({ S, docs, doc, addDoc, ops, tools, selectTool, IO, host, view, runFilterDirect, refreshAll, render, cropTo, viewEl, outDir: st, setLang, renderAllChrome });
})();

function runFilterDirect(id, params) {
  const f = [...ADJUSTMENTS, ...FILTERS, ...LAYER_STYLES].find((x) => x.id === id);
  if (LAYER_STYLES.includes(f)) STYLE_CTX.color = S.fg;
  const d = doc();
  const l = d.active;
  d.push(f.name);
  const out = f.run(l.canvas, { ...Object.fromEntries(f.params.map((p) => [p.key, p.def])), ...params });
  l.canvas = out;
  d.touch();
  refreshAll();
}
