// Prism without Electron: the same editor in a browser, on Android and on iPhone.
// It gives the page the `host` functions the desktop app normally provides:
// files are opened with the system file picker and saved as downloads (or shared on phones),
// settings live in the browser's storage.
(function () {
  if (window.host) return; // desktop app: Electron already provides it
  // Small screens: the panels (colour, layers, history) slide in from the right with a button.
  var css = document.createElement('style');
  css.textContent = 'canvas{touch-action:none}#panelsToggle{display:none;position:fixed;right:12px;bottom:36px;z-index:60;width:48px;height:48px;border-radius:50%;border:0;background:#3b82f6;color:#fff;font-size:20px;align-items:center;justify-content:center;box-shadow:0 6px 18px rgba(0,0,0,.4)}' +
    '@media (max-width: 760px){#panels{position:fixed;top:72px;right:0;bottom:24px;z-index:50;transform:translateX(100%);transition:transform .2s;box-shadow:-12px 0 30px rgba(0,0,0,.45)}' +
    'body.panels-open #panels{transform:none}#panelsToggle{display:flex}}';
  document.head.appendChild(css);
  document.addEventListener('DOMContentLoaded', function () {
    var b = document.createElement('button');
    b.id = 'panelsToggle'; b.type = 'button'; b.title = 'Layers'; b.textContent = '☰';
    b.onclick = function () { document.body.classList.toggle('panels-open'); };
    document.body.appendChild(b);
  });
  var KEY = 'prism.settings';
  var files = {}; // name -> { path, name, data } for files opened in this session
  var pendingSave = {}; // path -> suggested name

  var DEFAULTS = { locale: navigator.language || 'en', version: window.PRISM_VERSION || '', platform: 'web', language: 'auto', prefs: {}, grid: null, recent: [] };
  function load() { var s; try { s = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { s = {}; } return Object.assign({}, DEFAULTS, s, { locale: DEFAULTS.locale, version: DEFAULTS.version }); }
  function store(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { } }

  function pick(accept, multiple) {
    return new Promise(function (resolve) {
      var inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = accept;
      inp.multiple = !!multiple;
      inp.style.display = 'none';
      var done = false;
      inp.onchange = function () {
        done = true;
        var list = Array.prototype.slice.call(inp.files || []);
        Promise.all(list.map(function (f) {
          return f.arrayBuffer().then(function (b) {
            var item = { path: f.name, name: f.name, data: new Uint8Array(b) };
            files[f.name] = item;
            return item;
          });
        })).then(resolve);
        inp.remove();
      };
      window.addEventListener('focus', function once() {
        window.removeEventListener('focus', once);
        setTimeout(function () { if (!done) { resolve([]); inp.remove(); } }, 1500);
      });
      document.body.appendChild(inp);
      inp.click();
    });
  }

  var MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', psd: 'image/vnd.adobe.photoshop', prism: 'application/octet-stream' };

  function save(name, data) {
    var ext = (name.split('.').pop() || '').toLowerCase();
    var blob = new Blob([data], { type: MIME[ext] || 'application/octet-stream' });
    var file;
    try { file = new File([blob], name, { type: blob.type }); } catch (e) { file = null; }
    var phone = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (phone && file && navigator.canShare && navigator.canShare({ files: [file] })) {
      return navigator.share({ files: [file], title: name }).then(function () { return true; }, function () { return download(blob, name); });
    }
    return Promise.resolve(download(blob, name));
  }
  function download(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name; a.style.display = 'none';
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 4000);
    return true;
  }

  var IMAGES = '.png,.jpg,.jpeg,.webp,.gif,.bmp,.psd,image/*';
  window.host = {
    web: true,
    openDialog: function () { return pick(IMAGES + ',.prism', true); },
    openImageDialog: function () { return pick(IMAGES, false).then(function (l) { return l[0] || null; }); },
    readFile: function (p) { return files[p] ? Promise.resolve(files[p]) : Promise.reject(new Error('Open the file again with Open…')); },
    saveDialog: function (defaultName) { pendingSave[defaultName] = true; return Promise.resolve(defaultName); },
    writeFile: function (p, data) { return save(String(p).split(/[\\/]/).pop(), data); },
    recent: function () { return Promise.resolve([]); },
    addRecent: function () { return Promise.resolve(); },
    getSettings: function () { return Promise.resolve(load()); },
    setSettings: function (patch) { var s = Object.assign(load(), patch || {}); store(s); return Promise.resolve(s); },
    checkUpdates: function () { return Promise.resolve(null); },
    close: function () { return Promise.resolve(); },
    setTitle: function (t) { document.title = t; return Promise.resolve(); },
    showInFolder: function () { return Promise.resolve(); },
    openExternal: function (u) { window.open(u, '_blank', 'noopener'); return Promise.resolve(); },
    onOpenPath: function () { },
    onCloseRequest: function () { },
    selftestArgs: function () { return Promise.resolve(null); },
    selftestDone: function () { return Promise.resolve(); }
  };
})();
