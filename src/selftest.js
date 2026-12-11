// Automatic test: drives the real editor the way a person would and checks the pixels.
import { Doc } from './doc.js';
import * as Sel from './selection.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runSelfTest(ctx) {
  const { S, doc, addDoc, ops, tools, selectTool, IO, host, runFilterDirect, outDir } = ctx;
  const log = [];
  let ok = true;
  const check = (name, cond) => { log.push(`${cond ? 'ok  ' : 'FAIL'} ${name}`); if (!cond) ok = false; };
  const px = (canvas, x, y) => Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data);
  const near = (a, b, tol = 6) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
  const ev = (o = {}) => ({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, clientX: 0, clientY: 0, offsetX: 0, offsetY: 0, ...o });
  try {
    await sleep(500);
    addDoc(new Doc(800, 600, 'Selftest', '#ffffff'));
    const d = doc();
    check('new document', d.width === 800 && d.layers.length === 1 && near(px(d.composite(), 10, 10), [255, 255, 255, 255]));

    // brush stroke on a new layer
    ops.newLayer();
    S.fg = '#ff0000';
    S.brush.size = 30; S.brush.hardness = 1; S.brush.opacity = 1;
    const brush = tools.find((t) => t.id === 'brush');
    selectTool(brush);
    brush.down({ x: 100, y: 100 }, ev());
    brush.move({ x: 300, y: 100 }, ev());
    brush.up({ x: 300, y: 100 }, ev());
    check('brush paints red', near(px(d.composite(), 200, 100), [255, 0, 0, 255]));
    check('brush leaves other pixels', near(px(d.composite(), 200, 200), [255, 255, 255, 255]));

    // undo / redo
    ops.undo();
    check('undo removes the stroke', near(px(d.composite(), 200, 100), [255, 255, 255, 255]));
    ops.redo();
    check('redo brings it back', near(px(d.composite(), 200, 100), [255, 0, 0, 255]));

    // rectangle selection + fill
    const marquee = tools.find((t) => t.id === 'marquee');
    selectTool(marquee);
    marquee.down({ x: 400, y: 300 }, ev());
    marquee.move({ x: 500, y: 400 }, ev());
    marquee.up({ x: 500, y: 400 }, ev());
    check('marquee makes a selection', !!d.selection);
    ops.fill('#0000ff');
    check('fill stays inside the selection', near(px(d.composite(), 450, 350), [0, 0, 255, 255]) && near(px(d.composite(), 550, 350), [255, 255, 255, 255]));
    ops.invertSel();
    check('inverse selection', d.selection && Sel.maskBounds(d.selection).w === 800);
    ops.deselect();
    check('deselect', !d.selection);

    // magic wand on the blue square
    const wand = tools.find((t) => t.id === 'wand');
    S.sampleAll = true;
    wand.down({ x: 450, y: 350 }, ev());
    const b = d.selection && Sel.maskBounds(d.selection);
    check('magic wand finds the square', b && Math.abs(b.w - 100) <= 2 && Math.abs(b.h - 100) <= 2);
    ops.deselect();

    // move tool
    const move = tools.find((t) => t.id === 'move');
    selectTool(move);
    move.down({ x: 450, y: 350 }, ev());
    move.move({ x: 470, y: 350 }, ev());
    move.up({ x: 470, y: 350 }, ev());
    check('move shifts the layer', near(px(d.composite(), 515, 350), [0, 0, 255, 255]) && near(px(d.composite(), 405, 350), [255, 255, 255, 255]));

    // text layer
    S.fg = '#000000';
    const text = tools.find((t) => t.id === 'text');
    selectTool(text);
    text.down({ x: 50, y: 450 }, ev());
    text.ta.value = 'Prism';
    text.ta.dispatchEvent(new Event('input'));
    text.commit();
    const tl = d.layers.find((l) => l.text);
    check('text layer created', tl && tl.text.value === 'Prism' && tl.name === 'Prism');

    // shape tool makes its own layer
    const shape = tools.find((t) => t.id === 'shape');
    selectTool(shape);
    S.fg = '#00aa00'; S.shapeType = 'ellipse'; S.shapeFill = 'fill';
    const before = d.layers.length;
    shape.down({ x: 600, y: 50 }, ev());
    shape.move({ x: 700, y: 150 }, ev());
    shape.up({ x: 700, y: 150 }, ev());
    check('shape layer', d.layers.length === before + 1 && near(px(d.composite(), 650, 100), [0, 170, 0, 255]));

    // gradient on a new layer
    ops.newLayer();
    S.fg = '#000000'; S.bg = '#ffffff'; S.gradientType = 'linear';
    const grad = tools.find((t) => t.id === 'gradient');
    selectTool(grad);
    grad.down({ x: 0, y: 0 }, ev());
    grad.move({ x: 800, y: 0 }, ev());
    grad.up({ x: 800, y: 0 }, ev());
    const mid = px(d.active.canvas, 400, 300);
    check('gradient', mid[0] > 100 && mid[0] < 160);
    ops.deleteLayer();

    // filters
    runFilterDirect('invert', {});
    check('invert filter', near(px(d.active.canvas, 650, 100), [255, 85, 255, 255]));
    ops.undo();
    runFilterDirect('blur', { radius: 6 });
    check('blur filter softens', px(d.active.canvas, 650, 51)[3] < 255);
    ops.undo();

    // layer ops
    const n = d.layers.length;
    ops.duplicateLayer();
    check('duplicate layer', d.layers.length === n + 1);
    ops.mergeDown();
    check('merge down', d.layers.length === n);

    // image size and crop
    ops.rotateImage(90);
    check('rotate canvas', d.width === 600 && d.height === 800);
    ops.rotateImage(-90);
    ctx.cropTo({ x: 0, y: 0, w: 700, h: 500 });
    check('crop', d.width === 700 && d.height === 500);

    // save and reopen
    const prism = IO.savePrism(d);
    await host.writeFile(outDir + '/selftest.prism', prism);
    const re = await IO.openBytes(prism, 'selftest.prism');
    check('reopen .prism keeps layers', re.layers.length === d.layers.length && re.layers.some((l) => l.name === 'Prism'));
    check('reopen .prism keeps pixels', near(px(re.composite(), 200, 100), [255, 0, 0, 255]));
    const psd = IO.savePsd(d);
    await host.writeFile(outDir + '/selftest.psd', psd);
    const rp = await IO.openBytes(psd, 'selftest.psd');
    check('PSD round trip', rp.layers.length === d.layers.length && near(px(rp.composite(), 200, 100), [255, 0, 0, 255]));
    for (const [type, ext] of [['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp']]) {
      const data = await IO.exportImage(d, type, 0.9);
      await host.writeFile(`${outDir}/selftest.${ext}`, data);
      const img = await IO.imageFromBytes(data, 'x.' + ext);
      check(`export ${ext}`, img.width === 700 && img.height === 500);
    }
    ctx.render();
  } catch (e) {
    check('no errors: ' + (e && e.stack ? e.stack : e), false);
  }
  await host.selftestDone(ok, log.join('\n'));
}
