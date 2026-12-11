// Selections are stored as a document-sized mask canvas (white = selected)
import { makeCanvas } from './doc.js';

export function emptyMask(w, h) { return makeCanvas(w, h); }

export function rectMask(w, h, r, feather = 0) {
  const m = makeCanvas(w, h);
  const ctx = m.getContext('2d');
  if (feather) ctx.filter = `blur(${feather}px)`;
  ctx.fillStyle = '#fff';
  ctx.fillRect(r.x, r.y, r.w, r.h);
  return m;
}

export function ellipseMask(w, h, r, feather = 0) {
  const m = makeCanvas(w, h);
  const ctx = m.getContext('2d');
  if (feather) ctx.filter = `blur(${feather}px)`;
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, Math.max(0.5, r.w / 2), Math.max(0.5, r.h / 2), 0, 0, Math.PI * 2);
  ctx.fill();
  return m;
}

export function polyMask(w, h, pts, feather = 0) {
  const m = makeCanvas(w, h);
  const ctx = m.getContext('2d');
  if (feather) ctx.filter = `blur(${feather}px)`;
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.fill();
  return m;
}

export function allMask(w, h) { return rectMask(w, h, { x: 0, y: 0, w, h }); }

/** mode: replace | add | subtract | intersect */
export function combine(base, next, mode, w, h) {
  if (!base || mode === 'replace') return next;
  const m = makeCanvas(w, h);
  const ctx = m.getContext('2d');
  ctx.drawImage(base, 0, 0);
  ctx.globalCompositeOperation = mode === 'add' ? 'source-over' : mode === 'subtract' ? 'destination-out' : 'destination-in';
  ctx.drawImage(next, 0, 0);
  return isEmpty(m) ? null : m;
}

export function invert(mask, w, h) {
  const m = makeCanvas(w, h);
  const ctx = m.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  if (mask) {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.drawImage(mask, 0, 0);
  }
  return isEmpty(m) ? null : m;
}

export function isEmpty(mask) {
  const d = mask.getContext('2d').getImageData(0, 0, mask.width, mask.height).data;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return false;
  return true;
}

export function maskBounds(mask) {
  const { width: w, height: h } = mask;
  const d = mask.getContext('2d').getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (d[(y * w + x) * 4 + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Clip a canvas to the mask (in place). */
export function clipToMask(canvas, mask) {
  if (!mask) return canvas;
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0);
  ctx.restore();
  return canvas;
}

/** Build vector outline segments for marching ants (cached on the mask). */
export function outlinePath(mask) {
  if (mask._outline) return mask._outline;
  const { width: w, height: h } = mask;
  const d = mask.getContext('2d').getImageData(0, 0, w, h).data;
  const inside = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) inside[i] = d[i * 4 + 3] > 127 ? 1 : 0;
  const p = new Path2D();
  let segs = 0;
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : inside[y * w + x]);
  // horizontal edges
  for (let y = 0; y <= h; y++) {
    let start = -1;
    for (let x = 0; x <= w; x++) {
      const edge = x < w && at(x, y) !== at(x, y - 1);
      if (edge && start < 0) start = x;
      if (!edge && start >= 0) { p.moveTo(start, y); p.lineTo(x, y); start = -1; segs++; }
    }
  }
  // vertical edges
  for (let x = 0; x <= w; x++) {
    let start = -1;
    for (let y = 0; y <= h; y++) {
      const edge = y < h && at(x, y) !== at(x - 1, y);
      if (edge && start < 0) start = y;
      if (!edge && start >= 0) { p.moveTo(x, start); p.lineTo(x, y); start = -1; segs++; }
    }
  }
  mask._outline = p;
  mask._segments = segs;
  return p;
}

/** Flood-fill style region from a canvas: returns mask. */
export function regionMask(src, sx, sy, tolerance, contiguous, w, h) {
  sx = Math.floor(sx); sy = Math.floor(sy);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return null;
  const data = src.getContext('2d').getImageData(0, 0, w, h).data;
  const out = new Uint8ClampedArray(w * h * 4);
  const i0 = (sy * w + sx) * 4;
  const r0 = data[i0], g0 = data[i0 + 1], b0 = data[i0 + 2], a0 = data[i0 + 3];
  const tol = tolerance * 4.42; // 0..255 scale → euclidean-ish
  const match = (i) => {
    const dr = data[i] - r0, dg = data[i + 1] - g0, db = data[i + 2] - b0, da = data[i + 3] - a0;
    return Math.sqrt(dr * dr + dg * dg + db * db + da * da) <= tol;
  };
  if (!contiguous) {
    for (let i = 0; i < w * h; i++) if (match(i * 4)) { out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = out[i * 4 + 3] = 255; }
  } else {
    const seen = new Uint8Array(w * h);
    const stack = new Int32Array(w * h);
    let sp = 0;
    stack[sp++] = sy * w + sx;
    seen[sy * w + sx] = 1;
    while (sp) {
      const p = stack[--sp];
      const x = p % w;
      if (!match(p * 4)) continue;
      out[p * 4] = out[p * 4 + 1] = out[p * 4 + 2] = out[p * 4 + 3] = 255;
      if (x > 0 && !seen[p - 1]) { seen[p - 1] = 1; stack[sp++] = p - 1; }
      if (x < w - 1 && !seen[p + 1]) { seen[p + 1] = 1; stack[sp++] = p + 1; }
      if (p >= w && !seen[p - w]) { seen[p - w] = 1; stack[sp++] = p - w; }
      if (p < w * (h - 1) && !seen[p + w]) { seen[p + w] = 1; stack[sp++] = p + w; }
    }
  }
  const m = makeCanvas(w, h);
  m.getContext('2d').putImageData(new ImageData(out, w, h), 0, 0);
  return m;
}
