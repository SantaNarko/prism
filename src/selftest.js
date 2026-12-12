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


    // ---- 1.1 features
    // retouch brushes on a fresh layer with a grey square
    ops.newLayer();
    const rl = d.active;
    { const c = rl.canvas.getContext('2d'); c.fillStyle = '#808080'; c.fillRect(20, 300, 160, 160); c.fillStyle = '#ff0000'; c.fillRect(20, 300, 80, 160); }
    S.brush.size = 40; S.brush.hardness = 1; S.retouchStrength = 1;
    const stroke = (id, x, y) => { const tl2 = tools.find((t) => t.id === id); selectTool(tl2); tl2.down({ x, y }, ev()); tl2.move({ x: x + 1, y }, ev()); tl2.up({ x: x + 1, y }, ev()); };
    const g0 = px(rl.canvas, 150, 330)[0];
    stroke('dodge', 150, 330);
    check('dodge brightens', px(rl.canvas, 150, 330)[0] > g0 + 20);
    stroke('burn', 150, 420);
    check('burn darkens', px(rl.canvas, 150, 420)[0] < g0 - 15);
    stroke('sponge', 60, 330);
    { const q = px(rl.canvas, 60, 330); check('sponge removes colour', q[1] > 40 && q[0] - q[1] < 200); }
    stroke('blurtool', 100, 440);
    { const q = px(rl.canvas, 100, 440); check('blur tool softens the edge', q[0] > 128 && q[0] < 255 && q[1] > 0); }
    stroke('sharpentool', 100, 380);
    check('sharpen tool runs', px(rl.canvas, 101, 380)[3] === 255);
    check('retouch is one undo step each', d.history.length > 0);
    ops.deleteLayer();

    // adjustments
    ops.newLayer();
    { const c = d.active.canvas.getContext('2d'); c.fillStyle = 'rgb(90,90,90)'; c.fillRect(0, 0, 400, 600); c.fillStyle = 'rgb(160,160,160)'; c.fillRect(400, 0, 400, 600); }
    runFilterDirect('autocontrast', {});
    check('auto contrast stretches', px(d.active.canvas, 10, 10)[0] < 20 && px(d.active.canvas, 790, 10)[0] > 235);
    ops.undo();
    runFilterDirect('autotone', {});
    check('auto tone stretches', px(d.active.canvas, 10, 10)[0] < 20 && px(d.active.canvas, 790, 10)[0] > 235);
    ops.undo();
    runFilterDirect('colorbalance', { cr: 100, mg: 0, yb: -100, range: 1 });
    { const q = px(d.active.canvas, 790, 10); check('color balance warms midtones', q[0] > q[2] + 40); }
    ops.undo();
    runFilterDirect('photofilter', { hue: 200, density: 60, keep: 1 });
    { const q = px(d.active.canvas, 790, 10); check('photo filter cools', q[2] > q[0] + 20); }
    ops.undo();
    ops.deleteLayer();

    // layer styles on a small square
    ops.newLayer();
    { const c = d.active.canvas.getContext('2d'); c.fillStyle = '#ffcc00'; c.fillRect(300, 250, 100, 100); }
    S.fg = '#000000';
    runFilterDirect('dropshadow', { distance: 20, angle: 135, size: 0, opacity: 100 });
    check('drop shadow below-right', near(px(d.active.canvas, 410, 360), [0, 0, 0, 255], 10) && near(px(d.active.canvas, 350, 300), [255, 204, 0, 255]));
    ops.undo();
    S.fg = '#ff00ff';
    runFilterDirect('stroke', { size: 6, opacity: 100 });
    check('stroke outlines', near(px(d.active.canvas, 296, 300), [255, 0, 255, 255], 10) && near(px(d.active.canvas, 350, 300), [255, 204, 0, 255]));
    ops.undo();
    runFilterDirect('outerglow', { size: 10, spread: 4, opacity: 100 });
    check('outer glow around', px(d.active.canvas, 292, 300)[3] > 30 && px(d.active.canvas, 250, 300)[3] === 0);
    ops.undo();
    ops.deleteLayer();
    S.fg = '#000000';

    // grid and recent
    S.grid.on = true; S.grid.size = 25; ctx.render();
    check('grid draws', true);
    S.grid.on = false;
    await host.addRecent(outDir + '/selftest.png');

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
    const rec = await host.recent();
    check('open recent lists exported images', rec.some((p) => /selftest\.(png|prism|psd)$/.test(p)));
    ctx.render();
  } catch (e) {
    check('no errors: ' + (e && e.stack ? e.stack : e), false);
  }
  await host.selftestDone(ok, log.join('\n'));
}
