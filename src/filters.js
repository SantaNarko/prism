// Adjustments and filters. Each one turns a canvas into a new canvas.
import { makeCanvas, cloneCanvas } from './doc.js';

function withFilter(src, filter) {
  const c = makeCanvas(src.width, src.height);
  const ctx = c.getContext('2d');
  ctx.filter = filter;
  ctx.drawImage(src, 0, 0);
  return c;
}

function pixels(src, fn) {
  const c = cloneCanvas(src);
  const ctx = c.getContext('2d');
  const img = ctx.getImageData(0, 0, c.width, c.height);
  fn(img.data, c.width, c.height);
  ctx.putImageData(img, 0, 0);
  return c;
}

// Blur with edges extended so opaque images do not fade at the borders
export function blurCanvas(src, radius) {
  if (radius <= 0) return cloneCanvas(src);
  if (!isOpaque(src)) return withFilter(src, `blur(${radius}px)`);
  const pad = Math.ceil(radius * 3);
  const w = src.width, h = src.height;
  const big = makeCanvas(w + pad * 2, h + pad * 2);
  const b = big.getContext('2d');
  b.drawImage(src, pad, pad);
  b.drawImage(src, 0, 0, w, 1, pad, 0, w, pad);
  b.drawImage(src, 0, h - 1, w, 1, pad, h + pad, w, pad);
  b.drawImage(src, 0, 0, 1, h, 0, pad, pad, h);
  b.drawImage(src, w - 1, 0, 1, h, w + pad, pad, pad, h);
  b.drawImage(src, 0, 0, 1, 1, 0, 0, pad, pad);
  b.drawImage(src, w - 1, 0, 1, 1, w + pad, 0, pad, pad);
  b.drawImage(src, 0, h - 1, 1, 1, 0, h + pad, pad, pad);
  b.drawImage(src, w - 1, h - 1, 1, 1, w + pad, h + pad, pad, pad);
  const out = makeCanvas(w, h);
  const o = out.getContext('2d');
  o.filter = `blur(${radius}px)`;
  o.drawImage(big, -pad, -pad);
  return out;
}

function isOpaque(src) {
  const d = src.getContext('2d').getImageData(0, 0, src.width, src.height).data;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 255) return false;
  return true;
}

function convolve(src, k, divisor = 1, bias = 0, keepAlpha = true) {
  return pixels(src, (d, w, h) => {
    const s = new Uint8ClampedArray(d);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (let ky = -1; ky <= 1; ky++) for (let kx = -1; kx <= 1; kx++) {
        const xx = Math.min(w - 1, Math.max(0, x + kx)), yy = Math.min(h - 1, Math.max(0, y + ky));
        const i = (yy * w + xx) * 4, kv = k[(ky + 1) * 3 + kx + 1];
        r += s[i] * kv; g += s[i + 1] * kv; b += s[i + 2] * kv;
      }
      const o = (y * w + x) * 4;
      d[o] = r / divisor + bias; d[o + 1] = g / divisor + bias; d[o + 2] = b / divisor + bias;
      if (!keepAlpha) d[o + 3] = 255;
    }
  });
}

export const ADJUSTMENTS = [
  {
    id: 'brightness', name: 'Brightness/Contrast…', key: 'ctrl+m',
    params: [{ key: 'brightness', label: 'Brightness', min: -100, max: 100, def: 0 }, { key: 'contrast', label: 'Contrast', min: -100, max: 100, def: 0 }],
    run: (s, p) => withFilter(s, `brightness(${1 + p.brightness / 100}) contrast(${1 + p.contrast / 100})`),
  },
  {
    id: 'huesat', name: 'Hue/Saturation…', key: 'ctrl+u',
    params: [{ key: 'hue', label: 'Hue', min: -180, max: 180, def: 0 }, { key: 'sat', label: 'Saturation', min: -100, max: 100, def: 0 }, { key: 'light', label: 'Lightness', min: -100, max: 100, def: 0 }],
    run: (s, p) => {
      let c = withFilter(s, `hue-rotate(${p.hue}deg) saturate(${1 + p.sat / 100})`);
      if (p.light) c = pixels(c, (d) => {
        const f = p.light / 100;
        for (let i = 0; i < d.length; i += 4) for (let j = 0; j < 3; j++) d[i + j] = f > 0 ? d[i + j] + (255 - d[i + j]) * f : d[i + j] * (1 + f);
      });
      return c;
    },
  },
  {
    id: 'levels', name: 'Levels…', key: 'ctrl+l',
    params: [{ key: 'black', label: 'Shadows', min: 0, max: 254, def: 0 }, { key: 'gamma', label: 'Midtones', min: 10, max: 300, def: 100 }, { key: 'white', label: 'Highlights', min: 1, max: 255, def: 255 }],
    run: (s, p) => {
      const lut = new Uint8ClampedArray(256);
      const lo = Math.min(p.black, p.white - 1), hi = Math.max(p.white, lo + 1), g = p.gamma / 100;
      for (let i = 0; i < 256; i++) lut[i] = 255 * Math.pow(Math.min(1, Math.max(0, (i - lo) / (hi - lo))), 1 / g);
      return pixels(s, (d) => { for (let i = 0; i < d.length; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; } });
    },
  },
  {
    id: 'exposure', name: 'Exposure…',
    params: [{ key: 'ev', label: 'Exposure', min: -300, max: 300, def: 0 }, { key: 'warmth', label: 'Warmth', min: -100, max: 100, def: 0 }, { key: 'vibrance', label: 'Vibrance', min: -100, max: 100, def: 0 }],
    run: (s, p) => pixels(s, (d) => {
      const m = Math.pow(2, p.ev / 100), wr = p.warmth / 100, vb = p.vibrance / 100;
      for (let i = 0; i < d.length; i += 4) {
        let r = d[i] * m, g = d[i + 1] * m, b = d[i + 2] * m;
        r += 30 * wr; b -= 30 * wr;
        const mx = Math.max(r, g, b), avg = (r + g + b) / 3, amt = vb * (1 - (mx - Math.min(r, g, b)) / 255);
        r += (r - avg) * amt; g += (g - avg) * amt; b += (b - avg) * amt;
        d[i] = r; d[i + 1] = g; d[i + 2] = b;
      }
    }),
  },
  { id: 'bw', name: 'Black & White', params: [], run: (s) => withFilter(s, 'grayscale(1)') },
  { id: 'sepia', name: 'Sepia', params: [], run: (s) => withFilter(s, 'sepia(1)') },
  { id: 'invert', name: 'Invert', key: 'ctrl+i', params: [], run: (s) => withFilter(s, 'invert(1)') },
  {
    id: 'threshold', name: 'Threshold…',
    params: [{ key: 'level', label: 'Level', min: 1, max: 255, def: 128 }],
    run: (s, p) => pixels(s, (d) => { for (let i = 0; i < d.length; i += 4) { const v = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) >= p.level ? 255 : 0; d[i] = d[i + 1] = d[i + 2] = v; } }),
  },
  {
    id: 'posterize', name: 'Posterize…',
    params: [{ key: 'levels', label: 'Levels', min: 2, max: 32, def: 6 }],
    run: (s, p) => pixels(s, (d) => { const n = p.levels - 1; for (let i = 0; i < d.length; i += 4) for (let j = 0; j < 3; j++) d[i + j] = Math.round((d[i + j] / 255) * n) * (255 / n); }),
  },
];

export const FILTERS = [
  { id: 'blur', name: 'Gaussian Blur…', params: [{ key: 'radius', label: 'Radius (px)', min: 0, max: 100, step: 0.5, def: 4 }], run: (s, p) => blurCanvas(s, p.radius) },
  {
    id: 'motion', name: 'Motion Blur…',
    params: [{ key: 'angle', label: 'Angle', min: -90, max: 90, def: 0 }, { key: 'distance', label: 'Distance (px)', min: 1, max: 200, def: 20 }],
    run: (s, p) => {
      const c = makeCanvas(s.width, s.height), ctx = c.getContext('2d');
      const n = Math.min(60, Math.max(4, Math.round(p.distance / 2)));
      const a = (p.angle * Math.PI) / 180;
      for (let i = 0; i < n; i++) {
        const f = i / (n - 1) - 0.5;
        ctx.globalAlpha = 1 / (i + 1);
        ctx.drawImage(s, Math.cos(a) * p.distance * f, Math.sin(a) * p.distance * f);
      }
      return c;
    },
  },
  {
    id: 'sharpen', name: 'Sharpen…',
    params: [{ key: 'amount', label: 'Amount (%)', min: 0, max: 300, def: 80 }, { key: 'radius', label: 'Radius (px)', min: 0.5, max: 10, step: 0.5, def: 1.5 }],
    run: (s, p) => {
      const bl = blurCanvas(s, p.radius).getContext('2d').getImageData(0, 0, s.width, s.height).data;
      const k = p.amount / 100;
      return pixels(s, (d) => { for (let i = 0; i < d.length; i += 4) for (let j = 0; j < 3; j++) d[i + j] = d[i + j] + (d[i + j] - bl[i + j]) * k; });
    },
  },
  {
    id: 'noise', name: 'Add Noise…',
    params: [{ key: 'amount', label: 'Amount', min: 0, max: 100, def: 15 }, { key: 'mono', label: 'Monochrome (0/1)', min: 0, max: 1, def: 1 }],
    run: (s, p) => pixels(s, (d) => {
      const a = p.amount * 2.55;
      for (let i = 0; i < d.length; i += 4) {
        const n = (Math.random() - 0.5) * a;
        for (let j = 0; j < 3; j++) d[i + j] += p.mono ? n : (Math.random() - 0.5) * a;
      }
    }),
  },
  {
    id: 'pixelate', name: 'Pixelate…',
    params: [{ key: 'size', label: 'Cell size (px)', min: 2, max: 100, def: 10 }],
    run: (s, p) => {
      const sw = Math.max(1, Math.round(s.width / p.size)), sh = Math.max(1, Math.round(s.height / p.size));
      const small = makeCanvas(sw, sh);
      small.getContext('2d').drawImage(s, 0, 0, sw, sh);
      const c = makeCanvas(s.width, s.height), ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(small, 0, 0, s.width, s.height);
      return c;
    },
  },
  { id: 'emboss', name: 'Emboss', params: [], run: (s) => convolve(withFilter(s, 'grayscale(1)'), [-2, -1, 0, -1, 1, 1, 0, 1, 2]) },
  { id: 'edges', name: 'Find Edges', params: [], run: (s) => withFilter(convolve(s, [-1, -1, -1, -1, 8, -1, -1, -1, -1]), 'invert(1)') },
  {
    id: 'vignette', name: 'Vignette…',
    params: [{ key: 'amount', label: 'Amount', min: 0, max: 100, def: 50 }, { key: 'size', label: 'Size', min: 10, max: 100, def: 60 }],
    run: (s, p) => {
      const c = cloneCanvas(s), ctx = c.getContext('2d');
      const r = Math.hypot(s.width, s.height) / 2;
      const g = ctx.createRadialGradient(s.width / 2, s.height / 2, r * (p.size / 100) * 0.6, s.width / 2, s.height / 2, r);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, `rgba(0,0,0,${p.amount / 100})`);
      ctx.globalCompositeOperation = 'source-atop';
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, s.width, s.height);
      return c;
    },
  },
];
