# -*- coding: utf-8 -*-
"""把国家标准边界 + ETOPO1 真实高程打包成单文件 index.html。

数据出处：
  边界 / 断续线 / 岛礁 : DataV 中国省级行政区 GeoJSON（国家标准底图）
  高程                 : NOAA ETOPO1，经 Fatiando a Terra 重采样为 10' 网格
  全球陆地掩膜 / 河流  : Natural Earth 1:10m
  渲染库               : three.js r160 (UMD, 本地内联)
"""
import json, base64, re, math, pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / '_src'


def dp(pts, tol):
    """Douglas-Peucker，迭代实现，避免递归深度问题。"""
    n = len(pts)
    if n < 3:
        return pts
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1:
            continue
        x1, y1 = pts[a]
        x2, y2 = pts[b]
        dx, dy = x2 - x1, y2 - y1
        L = dx * dx + dy * dy
        best, bi = -1.0, -1
        for k in range(a + 1, b):
            x, y = pts[k]
            if L == 0:
                d = math.hypot(x - x1, y - y1)
            else:
                t = max(0.0, min(1.0, ((x - x1) * dx + (y - y1) * dy) / L))
                d = math.hypot(x - (x1 + t * dx), y - (y1 + t * dy))
            if d > best:
                best, bi = d, k
        if best > tol:
            keep[bi] = True
            stack.append((a, bi))
            stack.append((bi, b))
    return [pts[i] for i in range(n) if keep[i]]


def quant(ring, tol=0.018):
    """简化并量化到 0.01 度（约 1 km），返回整数坐标环。"""
    if len(ring) > 1 and ring[0] == ring[-1]:
        ring = ring[:-1]
    if len(ring) < 3:
        return None
    out = []
    for x, y in dp(ring, tol):
        p = [round(x * 100), round(y * 100)]
        if not out or out[-1] != p:
            out.append(p)
    return out if len(out) >= 3 else None


# ---------- 1. 国家标准边界 ----------
gj = json.loads((SRC / 'china_full.json').read_text(encoding='utf-8'))
polys, dash = [], []
for f in gj['features']:
    g = f['geometry']
    plist = g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]
    is_dash = str(f['properties'].get('adcode', '')) == '100000_JD'
    for poly in plist:
        rings = [r for r in (quant(r) for r in poly) if r]
        if not rings:
            continue
        if is_dash:
            dash.append(rings[0])
        else:
            polys.append(rings)

# ---------- 2. 高程 / 掩膜 / 河流 ----------
gd = (SRC / 'gd.js').read_text(encoding='utf-8')
GEO = json.loads(re.search(r'window\.GEO\s*=\s*(\{.*\})\s*;', gd, re.S).group(1))

data = {
    'nx': GEO['nx'], 'ny': GEO['ny'],
    'lon0': GEO['lon0'], 'lon1': GEO['lon1'],
    'lat0': GEO['lat0'], 'lat1': GEO['lat1'],
    'dem': GEO['dem'],
    'land': GEO['mask'],
    'polys': polys,
    'dash': dash,
    'rivers': [GEO['lines']['r1'], GEO['lines']['r2']],
}
payload = 'window.SAND=' + json.dumps(data, ensure_ascii=False, separators=(',', ':')) + ';'

# ---------- 3. 合成 ----------
three = (SRC / 'three.min.js').read_text(encoding='utf-8')
app = (SRC / 'app.js').read_text(encoding='utf-8')
tpl = (SRC / 'template.html').read_text(encoding='utf-8')
html = (tpl.replace('/*__THREE__*/', three)
           .replace('/*__DATA__*/', payload)
           .replace('/*__APP__*/', app))

# 安全：库代码里若含 </script> 会提前结束脚本块
if '</script' in three.lower() or '</script' in payload.lower() or '</script' in app.lower():
    raise SystemExit('ERROR: injected JS contains a literal </script>')

out = ROOT / 'index.html'
out.write_text(html, encoding='utf-8')
pts = sum(len(r) for p in polys for r in p)
print('polygons=%d rings=%d points=%d dash=%d' %
      (len(polys), sum(len(p) for p in polys), pts, len(dash)))
print('payload KB=%d  index.html KB=%d' %
      (len(payload.encode()) // 1024, out.stat().st_size // 1024))
