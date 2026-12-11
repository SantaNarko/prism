// Opening, saving and exporting
import { readPsd, writePsd } from 'ag-psd';
import { Doc, Layer, makeCanvas, renderText } from './doc.js';

const PSD_BLEND = {
  normal: 'source-over', multiply: 'multiply', screen: 'screen', overlay: 'overlay', darken: 'darken', lighten: 'lighten',
  'color dodge': 'color-dodge', 'color burn': 'color-burn', 'hard light': 'hard-light', 'soft light': 'soft-light',
  difference: 'difference', exclusion: 'exclusion', hue: 'hue', saturation: 'saturation', color: 'color', luminosity: 'luminosity',
};
const TO_PSD_BLEND = Object.fromEntries(Object.entries(PSD_BLEND).map(([k, v]) => [v, k]));

export async function imageFromBytes(bytes, name) {
  const type = /\.png$/i.test(name) ? 'image/png' : /\.webp$/i.test(name) ? 'image/webp' : /\.gif$/i.test(name) ? 'image/gif' : /\.bmp$/i.test(name) ? 'image/bmp' : 'image/jpeg';
  const bmp = await createImageBitmap(new Blob([bytes], { type }), { imageOrientation: 'from-image' });
  const c = makeCanvas(bmp.width, bmp.height);
  c.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close && bmp.close();
  return c;
}

export function baseName(name) { return String(name || 'Untitled').replace(/\.[^.]+$/, ''); }

export async function openBytes(bytes, name) {
  if (/\.prism$/i.test(name)) return openPrism(bytes, name);
  if (/\.psd$/i.test(name)) return openPsd(bytes, name);
  const img = await imageFromBytes(bytes, name);
  const doc = new Doc(img.width, img.height, baseName(name), null);
  const l = new Layer(img.width, img.height, 'Background');
  l.canvas = img;
  doc.layers.push(l);
  doc.activeId = l.id;
  return doc;
}

function openPsd(bytes, name) {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const psd = readPsd(buf, { skipThumbnail: true });
  const doc = new Doc(psd.width, psd.height, baseName(name), null);
  const flat = [];
  const walk = (list, hiddenParent) => {
    for (const ch of list || []) {
      if (ch.children) walk(ch.children, hiddenParent || ch.hidden);
      else flat.push({ ch, hidden: hiddenParent || ch.hidden });
    }
  };
  walk(psd.children, false);
  if (!flat.length && psd.canvas) flat.push({ ch: { name: 'Background', canvas: psd.canvas, left: 0, top: 0 }, hidden: false });
  for (const { ch, hidden } of flat) {
    const l = new Layer(psd.width, psd.height, ch.name || 'Layer');
    if (ch.canvas) l.ctx.drawImage(ch.canvas, ch.left || 0, ch.top || 0);
    l.visible = !hidden;
    l.opacity = ch.opacity ?? 1;
    l.blend = PSD_BLEND[ch.blendMode] || 'source-over';
    doc.layers.push(l);
  }
  doc.activeId = doc.layers.length ? doc.layers[doc.layers.length - 1].id : null;
  return doc;
}

async function openPrism(bytes, name) {
  const json = JSON.parse(new TextDecoder().decode(bytes));
  if (json.format !== 'prism') throw new Error('Not a Prism file');
  const doc = new Doc(json.width, json.height, baseName(name), null);
  for (const m of json.layers) {
    const l = new Layer(json.width, json.height, m.name);
    Object.assign(l, { visible: m.visible, opacity: m.opacity, blend: m.blend, locked: !!m.locked, text: m.text || null });
    if (m.png) {
      const img = await imageFromBytes(Uint8Array.from(atob(m.png.split(',')[1]), (c) => c.charCodeAt(0)), 'x.png');
      l.ctx.drawImage(img, 0, 0);
    }
    if (l.text) renderText(l, json.width, json.height);
    doc.layers.push(l);
  }
  doc.activeId = doc.layers[Math.min(json.active ?? 0, doc.layers.length - 1)]?.id;
  return doc;
}

export function savePrism(doc) {
  const json = {
    format: 'prism', version: 1, app: 'Prism', width: doc.width, height: doc.height, active: doc.activeIndex,
    layers: doc.layers.map((l) => ({
      name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, locked: l.locked, text: l.text,
      png: l.canvas.toDataURL('image/png'),
    })),
  };
  return new TextEncoder().encode(JSON.stringify(json));
}

export function savePsd(doc) {
  const psd = {
    width: doc.width, height: doc.height,
    canvas: doc.composite(),
    children: doc.layers.map((l) => ({
      name: l.name, canvas: l.canvas, left: 0, top: 0, hidden: !l.visible, opacity: l.opacity,
      blendMode: TO_PSD_BLEND[l.blend] || 'normal',
    })),
  };
  return new Uint8Array(writePsd(psd, { generateThumbnail: true }));
}

export async function exportImage(doc, type, quality) {
  let src = doc.composite();
  if (type === 'image/jpeg') {
    const c = makeCanvas(doc.width, doc.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(src, 0, 0);
    src = c;
  }
  const blob = await new Promise((r) => src.toBlob(r, type, quality));
  return new Uint8Array(await blob.arrayBuffer());
}
