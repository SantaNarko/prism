#!/usr/bin/env python3
"""Makes one self-contained HTML file (the browser and phone version) from renderer/.

  python3 scripts/web_page.py <version> <output.html>

Scripts and styles are put inside the page, and pictures from ../assets become data: URLs,
so the file works when it is opened straight from a folder or inside the phone apps.
"""
import base64
import pathlib
import re
import sys

root = pathlib.Path(__file__).resolve().parent.parent
ren = root / 'renderer'
version, out = sys.argv[1].lstrip('v'), pathlib.Path(sys.argv[2])
html = (ren / 'index.html').read_text(encoding='utf-8')


def asset(m):
    p = root / 'assets' / m.group(1)
    mime = 'image/svg+xml' if p.suffix == '.svg' else 'image/' + p.suffix.lstrip('.').replace('jpg', 'jpeg')
    return 'data:%s;base64,%s' % (mime, base64.b64encode(p.read_bytes()).decode())


def fix(text):
    return re.sub(r'\.\./assets/([\w.-]+)', asset, text)


def script(m):
    code = fix((ren / m.group(1)).read_text(encoding='utf-8')).replace('</script', '<\\/script')
    return '<script>\n' + code + '\n</script>'


def style(m):
    return '<style>\n' + fix((ren / m.group(1)).read_text(encoding='utf-8')) + '\n</style>'


html = re.sub(r'<link[^>]+href="([\w.-]+\.css)"[^>]*>', style, html)
html = re.sub(r'<script src="([\w.-]+\.js)"></script>', script, html)
html = html.replace('<head>', '<head>\n<script>window.PRISM_VERSION = %r;</script>' % version, 1)
html = re.sub(r'<meta[^>]+Content-Security-Policy[^>]*>\s*', '', html)
html = fix(html)
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(html, encoding='utf-8')
print('wrote', out, len(html) // 1024, 'KB')
