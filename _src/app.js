/* 中国地形沙盘 — 渲染与交互
 * 数据：DataV 国家标准边界 / NOAA ETOPO1 10' 高程 / Natural Earth 陆地与河流
 */
(function () {
'use strict';

const D = window.SAND;
const NX = D.nx, NY = D.ny, NV = NX * NY;
const LON0 = D.lon0, LON1 = D.lon1, LAT0 = D.lat0, LAT1 = D.lat1;
const DLON = (LON1 - LON0) / (NX - 1), DLAT = (LAT1 - LAT0) / (NY - 1);
const $ = id => document.getElementById(id);
const STILL = new URLSearchParams(location.search).has('still');   // 静帧模式，供离线截图用
let stillFrames = 0;

let ready = false;
addEventListener('error', e => {
  if (!ready) {
    const el = $('loading');
    if (el) { el.classList.remove('off'); el.style.color = '#e59a86'; el.textContent = '初始化失败：' + e.message; }
  } else {
    // 运行期的交互异常只提示，不把全屏加载层拉回来遮住沙盘
    console.warn('运行期错误：' + e.message);
    const r = $('readout'); if (r) r.textContent = '交互异常：' + e.message;
  }
});

/* ---------- 高程解码：Int16 小端，行序自 3°N 向北 ---------- */
const bin = atob(D.dem), ub = new Uint8Array(bin.length);
for (let i = 0; i < bin.length; i++) ub[i] = bin.charCodeAt(i);
const dv = new DataView(ub.buffer);
const Hraw = new Float32Array(NV);
for (let i = 0; i < NV; i++) Hraw[i] = dv.getInt16(i * 2, true);
const H = smoothGrid(Hraw);   // 渲染用轻度平滑，消除 10' 栅格的锯齿

function smoothGrid(src) {
  const out = new Float32Array(NV);
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    let s = 0, w = 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const jj = j + dj, ii = i + di;
      if (jj < 0 || jj >= NY || ii < 0 || ii >= NX) continue;
      const wt = (di === 0 && dj === 0) ? 4 : ((di === 0 || dj === 0) ? 2 : 1);
      s += src[jj*NX+ii] * wt; w += wt;
    }
    out[j*NX+i] = s / w;
  }
  return out;
}

/* ---------- Albers 等积圆锥投影（25°N / 47°N，中央经线 105°E） ---------- */
const D2R = Math.PI / 180, RE = 63.71, P1 = 25 * D2R, P2 = 47 * D2R, L0 = 105 * D2R;
const AN = (Math.sin(P1) + Math.sin(P2)) / 2;
const AC = Math.cos(P1) ** 2 + 2 * AN * Math.sin(P1);
const RHO0 = RE / AN * Math.sqrt(AC);
function albers(lon, lat) {
  const rho = RE / AN * Math.sqrt(AC - 2 * AN * Math.sin(lat * D2R));
  const th = AN * (lon * D2R - L0);
  return [rho * Math.sin(th), RHO0 - rho * Math.cos(th)];
}
const [CX, CY] = albers(105, 35);
function toXZ(lon, lat) { const p = albers(lon, lat); return [p[0] - CX, -(p[1] - CY)]; }

/* ---------- 场景常量 ---------- */
const K = 2.00;            // 1000 m → 2.0 场景单位
const K_REAL = 0.01;       // 真实 1:1：1 场景单位 = 100 km，故 1000 m → 0.01 单位
const EXAG_BASE = K / K_REAL;  // 200：默认档相对真实比例的放大倍数
const MAG_MAX = 500;       // 垂直放大倍数上限（相对真实 1:1）
const SEA_Y = -0.45;       // 海平面（200× 档）
const BASE_Y = -3.00;      // 沙盘底座底面（200× 档）
const state = { scheme: 'layer', labels: true, mag: EXAG_BASE };
function VS() { return state.mag / EXAG_BASE; }   // 地形/贴地元素统一系数
function BS() { return Math.max(0.12, VS()); }     // 人造托板系数：低倍率仍保留可见厚度
function seaY() { return SEA_Y * VS(); }
function magFromSlider(v) { return Math.max(1, Math.round(Math.pow(MAG_MAX, v / 100))); }
function sliderFromMag(m) { return 100 * Math.log(m) / Math.log(MAG_MAX); }
const dashMeshes = [];     // 断续线面片，高度随尺度同步
let gridHelper = null;

/* ---------- 颜色 ---------- */
const LAYER = [
  [0,    [61, 108, 72]], [200,  [92, 139, 76]], [500,  [141, 168, 83]],
  [1000, [190, 176, 104]], [2000, [210, 161, 90]], [3000, [192, 124, 69]],
  [4000, [160, 96, 57]], [5000, [127, 80, 61]], [6000, [213, 207, 192]]
];
function mix(a, b, t) { return [a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t, a[2]+(b[2]-a[2])*t]; }
function colorAt(h) {
  const st = LAYER;
  if (state.scheme === 'layer') {
    let c = st[0][1];
    for (const s of st) if (h >= s[0]) c = s[1];
    return c;
  }
  if (h <= st[0][0]) return st[0][1];
  for (let i = 1; i < st.length; i++) if (h <= st[i][0]) {
    const t = (h - st[i-1][0]) / (st[i][0] - st[i-1][0]);
    return mix(st[i-1][1], st[i][1], t);
  }
  return st[st.length-1][1];
}
function seaColor(h) { return mix([34, 92, 112], [11, 34, 50], Math.min(1, Math.max(0, -h / 5200))); }
function nbrColor(h) { return mix([44, 47, 41], [80, 76, 64], Math.min(1, Math.max(0, h / 5200))); }
function s2l(x) { x /= 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }

/* ---------- 掩膜：中国陆地（国家标准多边形栅格化） ---------- */
function buildChinaMask() {
  const c = document.createElement('canvas'); c.width = NX; c.height = NY;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#000'; g.fillRect(0, 0, NX, NY);
  g.fillStyle = '#fff';
  for (const rings of D.polys) {
    g.beginPath();
    for (const r of rings) {
      for (let k = 0; k < r.length; k++) {
        const x = (r[k][0] / 100 - LON0) / DLON + 0.5;
        const y = (LAT1 - r[k][1] / 100) / DLAT + 0.5;
        k ? g.lineTo(x, y) : g.moveTo(x, y);
      }
      g.closePath();
    }
    g.fill('evenodd');
  }
  const im = g.getImageData(0, 0, NX, NY).data;
  const m = new Uint8Array(NV);
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++)
    m[j*NX+i] = im[((NY-1-j)*NX+i)*4] > 110 ? 1 : 0;
  return m;
}
function buildLandMask(img) {
  const m = new Uint8Array(NV);
  if (!img) { for (let v = 0; v < NV; v++) m[v] = H[v] > -30 ? 1 : 0; return m; }
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  const dat = g.getImageData(0, 0, img.width, img.height).data;
  const W = img.width, HH = img.height, RES = 24;
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const lon = LON0 + i*DLON, lat = LAT0 + j*DLAT;
    let px = Math.round((lon - LON0) * RES), py = Math.round((LAT1 - lat) * RES);
    px = Math.max(0, Math.min(W-1, px)); py = Math.max(0, Math.min(HH-1, py));
    m[j*NX+i] = dat[(py*W+px)*4+2] > 110 ? 1 : 0;   // B 通道 = 全球陆地
  }
  return m;
}

/* ---------- 全局运行时 ---------- */
let CM, LM, baseY, Y, PX, PZ, terrain, scene, camera, renderer, sun, raycaster;
let W = innerWidth, HH = innerHeight;
const surfaces = [];   // 需要随高度夸张更新的贴地几何
const groups = {};

function surfaceY(lon, lat) {
  const fi = (lon - LON0) / DLON, fj = (lat - LAT0) / DLAT;
  if (fi < 0 || fj < 0 || fi > NX-1 || fj > NY-1) return seaY();
  const i = Math.min(Math.floor(fi), NX-2), j = Math.min(Math.floor(fj), NY-2);
  const tx = fi - i, ty = fj - j, v = j*NX+i;
  return (Y[v]*(1-tx) + Y[v+1]*tx)*(1-ty) + (Y[v+NX]*(1-tx) + Y[v+NX+1]*tx)*ty;
}
function registerSurface(geo, ll, fixed, off) {
  // 记住固定顶点（裙边底端）的原始高度，供 1:1 模式整体压扁
  const p = geo.attributes.position.array, n = ll.length / 2;
  const fy = new Float32Array(n);
  for (let k = 0; k < n; k++) if (fixed[k]) fy[k] = p[k*3+1];
  surfaces.push({ geo, ll, fixed, off, fy, n });
}
function updateSurfaces() {
  const vs = VS(), bs = BS();
  for (const s of surfaces) {
    const p = s.geo.attributes.position.array;
    for (let k = 0; k < s.n; k++) {
      if (s.fixed[k]) { p[k*3+1] = s.fy[k] * bs; continue; }
      p[k*3+1] = surfaceY(s.ll[k*2], s.ll[k*2+1]) + s.off[k] * vs;
    }
    s.geo.attributes.position.needsUpdate = true;
    if (s.geo.index) s.geo.computeVertexNormals();
  }
}

/* ---------- 地形网格 ---------- */
function buildTerrain() {
  baseY = new Float32Array(NV); Y = new Float32Array(NV);
  PX = new Float32Array(NV); PZ = new Float32Array(NV);
  const pos = new Float32Array(NV*3), col = new Float32Array(NV*3);
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const v = j*NX+i, lon = LON0+i*DLON, lat = LAT0+j*DLAT;
    const p = toXZ(lon, lat); PX[v] = p[0]; PZ[v] = p[1];
    pos[v*3] = p[0]; pos[v*3+2] = p[1];
    if (CM[v])      baseY[v] = Math.max(0, H[v]) / 1000 * K;
    else if (LM[v]) baseY[v] = Math.max(0, H[v]) / 1000 * K * 0.18;
    else            baseY[v] = 0;
  }
  const idx = new Uint32Array((NX-1)*(NY-1)*6);
  let q = 0;
  for (let j = 0; j < NY-1; j++) for (let i = 0; i < NX-1; i++) {
    const a = j*NX+i, b = a+1, c = a+NX, d = c+1;
    idx[q++]=a; idx[q++]=b; idx[q++]=c;
    idx[q++]=b; idx[q++]=d; idx[q++]=c;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.FrontSide });
  terrain = new THREE.Mesh(geo, mat);
  terrain.castShadow = true; terrain.receiveShadow = true;
  scene.add(terrain);
  applyHeights(); applyColors();
  geo.computeVertexNormals();
}
function applyHeights() {
  const vs = VS(), bs = BS(), sy = seaY();
  const p = terrain.geometry.attributes.position.array;
  for (let v = 0; v < NV; v++) {
    Y[v] = CM[v] || LM[v] ? baseY[v] * vs : sy;
    p[v*3+1] = Y[v];
  }
  terrain.geometry.attributes.position.needsUpdate = true;
  if (terrain.geometry.attributes.normal) terrain.geometry.computeVertexNormals();
  updateSurfaces();
  for (const m of dashMeshes) m.position.y = (SEA_Y + 0.07) * vs;
  if (gridHelper) gridHelper.position.y = (BASE_Y - 0.92) * bs;
  target.y = 1.2 * vs;
}
function applyColors() {
  const c = terrain.geometry.attributes.color.array;
  for (let v = 0; v < NV; v++) {
    const rgb = CM[v] ? colorAt(H[v]) : (LM[v] ? nbrColor(H[v]) : seaColor(H[v]));
    c[v*3] = s2l(rgb[0]); c[v*3+1] = s2l(rgb[1]); c[v*3+2] = s2l(rgb[2]);
  }
  terrain.geometry.attributes.color.needsUpdate = true;
}

/* ---------- 国界轮廓：Marching Squares ---------- */
function boundarySegments(m) {
  const out = [];
  const add = (a, b) => out.push([a, b]);
  for (let j = 0; j < NY-1; j++) for (let i = 0; i < NX-1; i++) {
    const c00 = m[j*NX+i], c10 = m[j*NX+i+1], c11 = m[(j+1)*NX+i+1], c01 = m[(j+1)*NX+i];
    const code = (c00?1:0)|(c10?2:0)|(c11?4:0)|(c01?8:0);
    if (!code || code === 15) continue;
    const T=[i+.5,j], R=[i+1,j+.5], B=[i+.5,j+1], L=[i,j+.5];
    switch (code) {
      case 1: add(L,T); break;         case 2: add(T,R); break;
      case 3: add(L,R); break;         case 4: add(R,B); break;
      case 5: add(L,T); add(R,B); break; case 6: add(T,B); break;
      case 7: add(L,B); break;         case 8: add(B,L); break;
      case 9: add(T,B); break;         case 10: add(T,R); add(B,L); break;
      case 11: add(R,B); break;        case 12: add(R,L); break;
      case 13: add(T,R); break;        case 14: add(L,T); break;
    }
  }
  return out;
}
function segEndpoints(s) {
  const [a, b] = s;
  const lo1 = LON0+a[0]*DLON, la1 = LAT0+a[1]*DLAT;
  const lo2 = LON0+b[0]*DLON, la2 = LAT0+b[1]*DLAT;
  return [lo1, la1, lo2, la2, toXZ(lo1,la1), toXZ(lo2,la2)];
}

/* 国界描边（带状）+ 陆块裙边（垂直壁） */
function buildCoast(segs) {
  const n = segs.length;
  // --- 描边带 ---
  {
    const pos = new Float32Array(n*4*3), ll = new Float32Array(n*4*2);
    const fixed = new Uint8Array(n*4), off = new Float32Array(n*4);
    const idx = new Uint32Array(n*6);
    for (let k = 0; k < n; k++) {
      const [lo1,la1,lo2,la2,p1,p2] = segEndpoints(segs[k]);
      let dx = p2[0]-p1[0], dz = p2[1]-p1[1];
      const L = Math.hypot(dx,dz) || 1;
      const nx = -dz/L*0.16, nz = dx/L*0.16;
      const P = [[p1[0]-nx,p1[1]-nz,lo1,la1],[p1[0]+nx,p1[1]+nz,lo1,la1],
                 [p2[0]-nx,p2[1]-nz,lo2,la2],[p2[0]+nx,p2[1]+nz,lo2,la2]];
      for (let t = 0; t < 4; t++) {
        const q = k*4+t;
        pos[q*3] = P[t][0]; pos[q*3+2] = P[t][1];
        ll[q*2] = P[t][2]; ll[q*2+1] = P[t][3]; off[q] = 0.10;
      }
      const b0 = k*4;
      idx[k*6]=b0; idx[k*6+1]=b0+1; idx[k*6+2]=b0+2;
      idx[k*6+3]=b0+1; idx[k*6+4]=b0+3; idx[k*6+5]=b0+2;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos,3));
    geo.setIndex(new THREE.BufferAttribute(idx,1));
    registerSurface(geo, ll, fixed, off);
    const m = new THREE.MeshBasicMaterial({ color: 0xf0cf8a, side: THREE.DoubleSide, transparent: true, opacity: 0.96, depthWrite: false });
    groups.bound.add(new THREE.Mesh(geo, m));
  }
  // --- 裙边 ---
  {
    const pos = new Float32Array(n*4*3), ll = new Float32Array(n*4*2);
    const fixed = new Uint8Array(n*4), off = new Float32Array(n*4);
    const idx = new Uint32Array(n*6);
    for (let k = 0; k < n; k++) {
      const [lo1,la1,lo2,la2,p1,p2] = segEndpoints(segs[k]);
      const P = [[p1[0],p1[1],lo1,la1,1],[p2[0],p2[1],lo2,la2,1],
                 [p2[0],p2[1],lo2,la2,0],[p1[0],p1[1],lo1,la1,0]];
      for (let t = 0; t < 4; t++) {
        const q = k*4+t;
        pos[q*3] = P[t][0]; pos[q*3+1] = P[t][4] ? BASE_Y : 0; pos[q*3+2] = P[t][1];
        ll[q*2] = P[t][2]; ll[q*2+1] = P[t][3];
        fixed[q] = P[t][4]; off[q] = 0;
      }
      const b0 = k*4;
      idx[k*6]=b0; idx[k*6+1]=b0+1; idx[k*6+2]=b0+2;
      idx[k*6+3]=b0; idx[k*6+4]=b0+2; idx[k*6+5]=b0+3;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos,3));
    geo.setIndex(new THREE.BufferAttribute(idx,1));
    registerSurface(geo, ll, fixed, off);
    geo.computeVertexNormals();
    const m = new THREE.MeshLambertMaterial({ color: 0x4a382a, side: THREE.DoubleSide });
    groups.coast.add(new THREE.Mesh(geo, m));
  }
}

/* ---------- 外框底座裙边 ---------- */
function buildBaseEdge() {
  const edge = [];
  for (let i = 0; i < NX-1; i++) edge.push([[i,0],[i+1,0]]);
  for (let j = 0; j < NY-1; j++) edge.push([[NX-1,j],[NX-1,j+1]]);
  for (let i = NX-1; i > 0; i--) edge.push([[i,NY-1],[i-1,NY-1]]);
  for (let j = NY-1; j > 0; j--) edge.push([[0,j],[0,j-1]]);
  const n = edge.length;
  const pos = new Float32Array(n*4*3), ll = new Float32Array(n*4*2);
  const fixed = new Uint8Array(n*4), off = new Float32Array(n*4);
  const idx = new Uint32Array(n*6);
  for (let k = 0; k < n; k++) {
    const [lo1,la1,lo2,la2,p1,p2] = segEndpoints(edge[k]);
    const P = [[p1[0],p1[1],lo1,la1,1],[p2[0],p2[1],lo2,la2,1],
               [p2[0],p2[1],lo2,la2,0],[p1[0],p1[1],lo1,la1,0]];
    for (let t = 0; t < 4; t++) {
      const q = k*4+t;
      pos[q*3] = P[t][0]; pos[q*3+1] = P[t][4] ? BASE_Y - 0.9 : 0; pos[q*3+2] = P[t][1];
      ll[q*2] = P[t][2]; ll[q*2+1] = P[t][3];
      fixed[q] = P[t][4]; off[q] = 0.01;
    }
    const b0 = k*4;
    idx[k*6]=b0; idx[k*6+1]=b0+1; idx[k*6+2]=b0+2;
    idx[k*6+3]=b0; idx[k*6+4]=b0+2; idx[k*6+5]=b0+3;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos,3));
  geo.setIndex(new THREE.BufferAttribute(idx,1));
  registerSurface(geo, ll, fixed, off);
  geo.computeVertexNormals();
  const m = new THREE.MeshLambertMaterial({ color: 0x1b2822, side: THREE.DoubleSide });
  scene.add(new THREE.Mesh(geo, m));
}

/* ---------- 折线 → 贴地 LineSegments ---------- */
function makeLines(lines, color, opacity, yOff) {
  let cnt = 0;
  for (const ln of lines) cnt += Math.max(0, ln.length - 1) * 2;
  const pos = new Float32Array(cnt*3), ll = new Float32Array(cnt*2);
  const fixed = new Uint8Array(cnt), off = new Float32Array(cnt);
  let q = 0;
  for (const ln of lines) {
    for (let k = 0; k < ln.length-1; k++) {
      for (const p of [ln[k], ln[k+1]]) {
        const xz = toXZ(p[0], p[1]);
        pos[q*3] = xz[0]; pos[q*3+2] = xz[1];
        ll[q*2] = p[0]; ll[q*2+1] = p[1]; off[q] = yOff;
        q++;
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos,3));
  registerSurface(geo, ll, fixed, off);
  return new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
    color, transparent: true, opacity, depthWrite: false
  }));
}
function provinceLines() {
  const out = [];
  for (const rings of D.polys) for (const r of rings) {
    const ln = r.map(p => [p[0]/100, p[1]/100]);
    if (ln.length > 1) out.push(ln);
  }
  return out;
}
function decodeDelta(arrs) {
  const out = [];
  for (const f of arrs) {
    let x = f[0]/100, y = f[1]/100;
    const ln = [[x,y]];
    for (let i = 2; i < f.length; i += 2) { x += f[i]/100; y += f[i+1]/100; ln.push([x,y]); }
    if (ln.length > 1) out.push(ln);
  }
  return out;
}
function inChinaPt(lon, lat) {
  const i = Math.round((lon - LON0) / DLON), j = Math.round((lat - LAT0) / DLAT);
  return i >= 0 && i < NX && j >= 0 && j < NY && CM[j*NX+i] === 1;
}
function clipLines(lines) {
  const out = [];
  for (const ln of lines) {
    let cur = [];
    for (const p of ln) {
      if (inChinaPt(p[0], p[1])) cur.push(p);
      else { if (cur.length > 1) out.push(cur); cur = []; }
    }
    if (cur.length > 1) out.push(cur);
  }
  return out;
}
function gridLines() {
  const out = [];
  for (let lon = 70; lon <= 140; lon += 10) {
    const ln = []; for (let lat = 3; lat <= 55; lat += 1) ln.push([lon,lat]); out.push(ln);
  }
  for (let lat = 10; lat <= 50; lat += 10) {
    const ln = []; for (let lon = 70; lon <= 140; lon += 1) ln.push([lon,lat]); out.push(ln);
  }
  return out;
}

/* ---------- 南海断续线（贴海面） ---------- */
function buildDash() {
  for (const r of D.dash) {
    const pts = r.map(p => [p[0]/100, p[1]/100]);
    let cx = 0, cy = 0;
    pts.forEach(p => { cx += p[0]; cy += p[1]; });
    cx /= pts.length; cy /= pts.length;
    pts.forEach(p => {                       // 径向膨胀，让断续线在沙盘上清晰可辨
      const dx = p[0]-cx, dy = p[1]-cy, L = Math.hypot(dx, dy) || 1;
      p[0] += dx/L * 0.10; p[1] += dy/L * 0.10;
    });
    const sh = new THREE.Shape();
    pts.forEach((p, k) => {
      const xz = toXZ(p[0], p[1]);
      k ? sh.lineTo(xz[0], -xz[1]) : sh.moveTo(xz[0], -xz[1]);
    });
    sh.closePath();
    const geo = new THREE.ShapeGeometry(sh);
    geo.rotateX(-Math.PI/2);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      color: 0xe0bd7e, side: THREE.DoubleSide, transparent: true, opacity: 0.95, depthWrite: false
    }));
    mesh.position.y = (SEA_Y + 0.07) * VS();
    dashMeshes.push(mesh);
    groups.dash.add(mesh);
  }
}

/* ---------- 场景 ---------- */
const cam = { az: -0.22, pol: 0.86, dist: 98, taz: -0.22, tpol: 0.86, tdist: 98 };
const target = new THREE.Vector3(0, 1.2, 0);
const VIEWS = {
  top:   { pol: 0.10, az: 0,     dist: 104 },
  tilt:  { pol: 0.86, az: -0.22, dist: 98 },
  low:   { pol: 1.18, az: -0.22, dist: 112 }
};
function updateCamera() {
  const r = cam.dist;
  camera.position.set(
    target.x + r*Math.sin(cam.pol)*Math.sin(cam.az),
    target.y + r*Math.cos(cam.pol),
    target.z + r*Math.sin(cam.pol)*Math.cos(cam.az)
  );
  camera.lookAt(target);
  sun.position.set(target.x - 48, target.y + 78, target.z + 52);
  sun.target.position.copy(target);
  sun.target.updateMatrixWorld();
}
function setView(k) {
  const v = VIEWS[k] || VIEWS.tilt;
  cam.tpol = v.pol; cam.taz = v.az; cam.tdist = v.dist;
  document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === k));
}

/* ---------- 地名标注 ---------- */
const PLACES = [
  {n:'青藏高原',      lo:89.0, la:33.2, t:'hi'},
  {n:'喜马拉雅山脉',  lo:84.0, la:28.4, t:'mt'},
  {n:'珠穆朗玛峰',    lo:86.93,la:27.99,t:'pk'},
  {n:'昆仑山脉',      lo:84.5, la:35.8, t:'mt'},
  {n:'天山山脉',      lo:82.0, la:42.6, t:'mt'},
  {n:'横断山脉',      lo:99.6, la:28.6, t:'mt'},
  {n:'塔里木盆地',    lo:83.5, la:40.6, t:'bas'},
  {n:'准噶尔盆地',    lo:86.5, la:45.4, t:'bas'},
  {n:'柴达木盆地',    lo:95.0, la:37.2, t:'bas'},
  {n:'四川盆地',      lo:105.0,la:30.5, t:'bas'},
  {n:'内蒙古高原',    lo:111.0,la:42.0, t:'hi'},
  {n:'黄土高原',      lo:108.8,la:36.4, t:'hi'},
  {n:'云贵高原',      lo:103.4,la:25.6, t:'hi'},
  {n:'东北平原',      lo:124.0,la:45.2, t:'pl'},
  {n:'华北平原',      lo:116.3,la:36.0, t:'pl'},
  {n:'长江中下游平原',lo:117.0,la:30.3, t:'pl'},
  {n:'东南丘陵',      lo:115.8,la:25.4, t:'pl'},
  {n:'台湾山脉',      lo:121.0,la:23.7, t:'mt'},
  {n:'北京',          lo:116.4,la:39.9, t:'city'},
  {n:'拉萨',          lo:91.1, la:29.65,t:'city'},
  {n:'乌鲁木齐',      lo:87.6, la:43.8, t:'city'},
  {n:'成都',          lo:104.1,la:30.65,t:'city'},
  {n:'上海',          lo:121.5,la:31.2, t:'city'},
  {n:'台北',          lo:121.5,la:25.05,t:'city'},
  {n:'海口',          lo:110.3,la:20.0, t:'city'},
  {n:'南海',          lo:114.5,la:12.5, t:'sea'},
  {n:'东海',          lo:124.5,la:28.0, t:'sea'},
  {n:'黄海',          lo:123.5,la:35.0, t:'sea'},
  {n:'渤海',          lo:119.5,la:39.0, t:'sea'}
];
let labels = [];
function buildLabels() {
  const box = $('labels');
  labels = PLACES.map(p => {
    const el = document.createElement('div');
    el.className = 'lb ' + p.t;
    el.innerHTML = '<span class="dot"></span><span class="txt">' + p.n + '</span>';
    box.appendChild(el);
    const xz = toXZ(p.lo, p.la);
    return { p, el, x: xz[0], z: xz[1], w: 0, h: 0 };
  });
  requestAnimationFrame(() => labels.forEach(o => { o.w = o.el.offsetWidth; o.h = o.el.offsetHeight; }));
}
function updateLabels() {
  if (!state.labels) { for (const o of labels) o.el.style.opacity = 0; return; }
  const placed = [];
  const v = new THREE.Vector3();
  for (const o of labels) {
    v.set(o.x, surfaceY(o.p.lo, o.p.la) + 0.42 * VS(), o.z).project(camera);
    const sx = (v.x*.5+.5)*W, sy = (-v.y*.5+.5)*HH;
    if (v.z > 1 || v.z < -1 || sx < 60 || sx > W-60 || sy < 70 || sy > HH-50) {
      o.el.style.opacity = 0; continue;
    }
    const w = o.w || 62, h = o.h || 17;
    const r = { x: sx, y: sy - h/2, w, h };
    let clash = false;
    for (const q of placed) {
      if (Math.abs(r.x-q.x) < (r.w+q.w)/2 + 15 && Math.abs(r.y-q.y) < (r.h+q.h)/2 + 9) { clash = true; break; }
    }
    if (clash) { o.el.style.opacity = 0; continue; }
    placed.push(r);
    o.el.style.transform = 'translate(' + sx + 'px,' + (sy - h/2) + 'px)';
    o.el.style.opacity = 1;
  }
}

/* ---------- 图例 ---------- */
const LG_ROWS = [
  [6200,'#d5cfc0','极高山 / 雪线'], [5200,'#7f503d','高高原'],
  [4200,'#a06039','高原面'],       [3200,'#c07c45','高山'],
  [2200,'#d2a15a','中山 / 高原'],  [1200,'#beb068','低山 / 台地'],
  [650, '#8da853','丘陵 / 岗地'],  [300, '#5c8b4c','低丘'],
  [50,  '#3d6c48','平原']
];
const LG_TXT = ['6000 +','5000','4000','3000','2000','1000','500','200','0'];
function buildLegend() {
  $('legend').innerHTML = LG_ROWS.map((r,i) =>
    '<div class="lg"><span class="sw" data-h="'+r[0]+'" style="background:'+r[1]+'"></span>' +
    '<span class="tx">'+LG_TXT[i]+'</span><span class="nm">'+r[2]+'</span></div>').join('');
  $('legendExtra').innerHTML =
    '<div class="lg"><span class="sw" style="background:#225c70"></span><span class="tx">海面</span><span class="nm">0 m 以下</span></div>' +
    '<div class="lg"><span class="sw" style="background:#5b5a4e"></span><span class="tx">境外</span><span class="nm">背景地形</span></div>';
  refreshLegend();
}
function refreshLegend() {
  if (state.scheme === 'layer') { LG_ROWS.forEach((r,i) =>
    document.querySelectorAll('#legend .sw')[i].style.background = r[1]); return; }
  const sw = document.querySelectorAll('#legend .sw');
  LG_ROWS.forEach((r,i) => {
    const c = colorAt(r[0]);
    sw[i].style.background = 'rgb('+c.map(Math.round).join(',')+')';
  });
}

/* ---------- 南海诸岛插图 ---------- */
function buildInset() {
  const W0 = 180, H0 = 216, lo0 = 105, lo1 = 123, la0 = 2.5, la1 = 23;
  const X = lo => ((lo-lo0)/(lo1-lo0)*W0).toFixed(1);
  const Y = la => ((la1-la)/(la1-la0)*H0).toFixed(1);
  let s = '<rect width="180" height="216" fill="#0d1512"/>';
  for (let lo = 108; lo <= 122; lo += 4)
    s += '<line x1="'+X(lo)+'" y1="0" x2="'+X(lo)+'" y2="216" stroke="#1d2b24" stroke-width=".6"/>';
  for (let la = 5; la <= 22; la += 4)
    s += '<line x1="0" y1="'+Y(la)+'" x2="180" y2="'+Y(la)+'" stroke="#1d2b24" stroke-width=".6"/>';
  for (const r of D.dash)
    s += '<polygon points="'+r.map(p => X(p[0]/100)+','+Y(p[1]/100)).join(' ') +
         '" fill="#d9b677" opacity=".95"/>';
  for (const rings of D.polys) for (const r of rings) {
    if (!r.every(p => p[0]/100 > 105 && p[1]/100 < 21.5)) continue;
    s += '<polygon points="'+r.map(p => X(p[0]/100)+','+Y(p[1]/100)).join(' ') +
         '" fill="#7fa876" stroke="#c7d6bb" stroke-width=".3"/>';
  }
  const txt = [['西沙群岛',112.3,16.9],['中沙群岛',114.6,15.5],['南沙群岛',114.2,10.4],
               ['东沙群岛',116.9,20.8],['曾母暗沙',112.3,3.9],['海南岛',109.7,19.3]];
  for (const t of txt)
    s += '<text x="'+X(t[1])+'" y="'+Y(t[2])+'" fill="#d6e0cd" font-size="7.4" text-anchor="middle" ' +
         'style="paint-order:stroke;stroke:#0d1512;stroke-width:2.2px">'+t[0]+'</text>';
  $('southSea').innerHTML = s;
}

/* ---------- 交互 ---------- */
function updateVHint() {
  const m = state.mag, o = $('exagVal'), h = $('vHint');
  o.textContent = m === 1 ? '1 : 1' : m + '×';
  document.querySelectorAll('[data-mag]').forEach(b =>
    b.classList.toggle('on', Number(b.dataset.mag) === m));
  if (m === 1) {
    h.innerHTML = '严格真实 1:1（1 单位 = 100 km）。版图东西约 5000 km，珠峰 8.8 km 仅千分之一，全国视图必然接近平面 —— 这是几何比例决定的，不是渲染错误。向右拖滑块放大垂直起伏，约 80–120× 即可看出三级阶梯。底座是示意托板，不计入比例。';
  } else {
    h.innerHTML = '当前垂直放大 ' + m + ' 倍（相对真实 1:1）；水平距离始终为真实比例。1× 为严格真实比例，往右拖可逐级凸显三级阶梯。';
  }
}
function bindUI() {
  $('exag').addEventListener('input', e => {
    state.mag = magFromSlider(parseFloat(e.target.value));
    updateVHint();
    applyHeights();
  });
  document.querySelectorAll('[data-mag]').forEach(b => b.addEventListener('click', () => {
    state.mag = Number(b.dataset.mag);
    $('exag').value = String(Math.round(sliderFromMag(state.mag)));
    updateVHint();
    applyHeights();
  }));
  document.querySelectorAll('[data-scheme]').forEach(b => b.addEventListener('click', () => {
    state.scheme = b.dataset.scheme;
    document.querySelectorAll('[data-scheme]').forEach(x => x.classList.toggle('on', x === b));
    applyColors(); refreshLegend();
  }));
  document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.view === 'reset') { setView('tilt'); }
    else setView(b.dataset.view);
  }));
  const map = { lyBound:'bound', lyDash:'dash', lyRiver:'river', lyGrid:'grid' };
  Object.keys(map).forEach(id => $(id).addEventListener('change', e => {
    groups[map[id]].visible = e.target.checked;
  }));
  $('lyLabel').addEventListener('change', e => { state.labels = e.target.checked; });

  const cv = $('cv');
  let drag = false, lx = 0, ly = 0;
  cv.addEventListener('pointerdown', e => {
    drag = true; lx = e.clientX; ly = e.clientY; cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', e => {
    if (drag) {
      cam.taz -= (e.clientX - lx) * 0.0055;
      cam.tpol = Math.max(0.06, Math.min(1.32, cam.tpol - (e.clientY - ly) * 0.0045));
      lx = e.clientX; ly = e.clientY;
    }
    pend = { x: e.clientX, y: e.clientY };
  });
  const stop = () => { drag = false; };
  cv.addEventListener('pointerup', stop); cv.addEventListener('pointercancel', stop);
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    cam.tdist = Math.max(5, Math.min(235, cam.tdist * (1 + Math.sign(e.deltaY) * 0.10)));
  }, { passive: false });
  cv.addEventListener('dblclick', () => setView('tilt'));
  addEventListener('resize', () => {
    W = innerWidth; HH = innerHeight;
    camera.aspect = W / HH; camera.updateProjectionMatrix();
    renderer.setSize(W, HH);
  });
}

/* ---------- 悬停读数 / 比例尺 ---------- */
let pend = null, lastPick = 0;
function pick(p) {
  if (!raycaster || !terrain) return;
  raycaster.setFromCamera(new THREE.Vector2(p.x/W*2-1, -(p.y/HH*2-1)), camera);
  const hits = raycaster.intersectObject(terrain, false);
  if (!hits.length || !hits[0].face) { $('readout').textContent = '指向沙盘以读取经纬度与海拔'; return; }
  const v = hits[0].face.a, i = v % NX, j = (v / NX) | 0;
  const lon = LON0 + i*DLON, lat = LAT0 + j*DLAT, h = Math.round(Hraw[v]);
  const zone = !CM[v] ? (LM[v] ? '境外陆地' : '海域')
    : h < 0 ? '洼地 / 海面' : h < 200 ? '平原' : h < 500 ? '丘陵'
    : h < 1000 ? '低山 / 高原边缘' : h < 2000 ? '高原 / 中山'
    : h < 4000 ? '高山 / 高原' : '高高原 / 极高山';
  $('readout').innerHTML = '东经 ' + lon.toFixed(2) + '° · 北纬 ' + lat.toFixed(2) +
    '° &nbsp;|&nbsp; 海拔 <em>' + h + ' m</em> &nbsp;|&nbsp; ' + zone +
    (CM[v] ? '' : ' · 非中国境内');
}
function updateScale() {
  const worldPerPx = 2 * Math.tan(camera.fov*D2R/2) * cam.dist / HH;
  const kmPerPx = worldPerPx * 100;                 // 1 场景单位 = 100 km
  const nice = [25,50,100,200,500,1000,2000];
  let km = nice[0];
  for (const n of nice) if (n <= 105*kmPerPx) km = n;
  $('scaleBar').style.width = (km/kmPerPx).toFixed(0) + 'px';
  $('scaleTxt').textContent = km + ' km';
}

/* ---------- 主循环 ---------- */
function tick(now) {
  cam.az   += (cam.taz   - cam.az)   * 0.13;
  cam.pol  += (cam.tpol  - cam.pol)  * 0.13;
  cam.dist += (cam.tdist - cam.dist) * 0.13;
  updateCamera();
  if (pend && now - lastPick > 95) { pick(pend); lastPick = now; pend = null; }
  updateLabels();
  updateScale();
  renderer.render(scene, camera);
  if (!STILL || ++stillFrames < 30) requestAnimationFrame(tick);
}

/* ---------- 启动 ---------- */
function init(landImg) {
  CM = buildChinaMask(); LM = buildLandMask(landImg);
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0a0f0d);
  scene.fog = new THREE.Fog(0x0a0f0d, 175, 340);

  camera = new THREE.PerspectiveCamera(45, W/HH, 0.5, 800);
  raycaster = new THREE.Raycaster();
  renderer = new THREE.WebGLRenderer({ canvas: $('cv'), antialias: true, preserveDrawingBuffer: STILL });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.setSize(W, HH);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  scene.add(new THREE.AmbientLight(0xffffff, 0.42));
  sun = new THREE.DirectionalLight(0xfff1da, 1.28);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -62; sc.right = 62; sc.top = 62; sc.bottom = -62; sc.near = 1; sc.far = 260;
  sc.updateProjectionMatrix();
  sun.shadow.bias = -0.0006;
  scene.add(sun); scene.add(sun.target);

  const grid = new THREE.GridHelper(240, 48, 0x22332a, 0x17241d);
  grid.position.y = BASE_Y - 0.92;
  gridHelper = grid;
  scene.add(grid);

  groups.bound = new THREE.Group(); groups.coast = new THREE.Group();
  groups.dash = new THREE.Group(); groups.river = new THREE.Group();
  groups.grid = new THREE.Group();
  Object.values(groups).forEach(g => scene.add(g));
  groups.grid.visible = false;

  buildTerrain();
  const segs = boundarySegments(CM);
  buildCoast(segs);
  buildBaseEdge();
  groups.bound.add(makeLines(provinceLines(), 0xe6d8b4, 0.22, 0.13));
  const riverLines = clipLines(decodeDelta(D.rivers[0]).concat(decodeDelta(D.rivers[1])));
  groups.river.add(makeLines(riverLines, 0x82c4e2, 0.55, 0.16));
  groups.grid.add(makeLines(gridLines(), 0x6f9c92, 0.30, 0.04));
  buildDash();
  updateSurfaces();

  buildLabels(); buildLegend(); buildInset(); bindUI(); updateVHint();
  updateCamera();
  $('loading').classList.add('off');
  ready = true;
  requestAnimationFrame(tick);
}

const img = new Image();
img.onload = () => init(img);
img.onerror = () => init(null);
img.src = D.land;

})();
