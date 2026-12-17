/* 回归验证：初始化 / 悬停 / 垂直比例切换 / 拖拽旋转方向
 * 用 Edge CDP 抓真实帧，覆盖 file:// 与 http:// 两种打开方式。
 */
const { spawn } = require('child_process');
const fs = require('fs');

const DIR = 'C:/Users/a/WorkBuddy/2026-12-03-14-47-44/china-sandbox/_src';
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9334;
const FILE_URL = 'file:///C:/Users/a/WorkBuddy/2026-12-03-14-47-44/china-sandbox/index.html';
const HTTP_URL = 'http://127.0.0.1:8765/index.html?verify=' + Date.now();

const child = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader',
  '--no-first-run', '--no-default-browser-check',
  '--user-data-dir=' + DIR + '/edge-verify',
  '--remote-debugging-port=' + PORT,
  '--window-size=1440,900', 'about:blank'
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));
let exceptions = [];

(async () => {
  let pages = null;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch('http://127.0.0.1:' + PORT + '/json');
      const j = await r.json();
      if (j.length) { pages = j; break; }
    } catch (e) { /* not ready */ }
    await sleep(250);
  }
  if (!pages) throw new Error('DevTools endpoint not ready');
  const page = pages.find(t => t.type === 'page') || pages[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0;
  const waiting = new Map();
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      exceptions.push((d.text || '') + ' | ' + ((d.exception && d.exception.description) || '').split('\n')[0]);
    }
  };
  const send = (method, params = {}) => new Promise(res => {
    const id = ++seq; waiting.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    return r.result && r.result.result ? r.result.result.value : null;
  };
  const cap = async name => {
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    if (!r.result || !r.result.data) throw new Error('capture failed: ' + name);
    const p = DIR + '/' + name + '.png';
    fs.writeFileSync(p, Buffer.from(r.result.data, 'base64'));
    console.log('  shot', name, fs.statSync(p).size, 'bytes');
  };
  const uiState = `JSON.stringify({
    magBtn: (document.querySelector('[data-mag].on')||{dataset:{mag:'none'}}).dataset.mag,
    out: document.getElementById('exagVal').textContent,
    slider: document.getElementById('exag').value,
    hint: document.getElementById('vHint').textContent.trim(),
    loading: document.getElementById('loading').className,
    readout: document.getElementById('readout').textContent.trim()
  })`;
  const labelAvgX = `(()=>{let s=0,n=0;for(const e of document.querySelectorAll('.lb')){
    s+=e.getBoundingClientRect().left;n++;}return n?+(s/n).toFixed(2):0;})()`;

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // ---- 1. 两种打开方式：初始化 + 悬停 ----
  for (const [label, url] of [['file:// 双击打开', FILE_URL], ['http:// 本地服务', HTTP_URL]]) {
    exceptions = [];
    await send('Page.navigate', { url });
    await sleep(6500);
    await js(`(()=>{const c=document.getElementById('cv');
      for(const [x,y] of [[720,450],[640,410],[820,520],[760,470]])
        c.dispatchEvent(new PointerEvent('pointermove',{clientX:x,clientY:y,bubbles:true}));
      return 1;})()`);
    await sleep(1000);
    const st = JSON.parse(await js(uiState) || '{}');
    const ok = exceptions.length === 0 && st.loading === 'off' && /海拔|指向沙盘/.test(st.readout || '');
    console.log('\n=== ' + label + ' ===');
    console.log('  UI     :', st.out, '| slider =', st.slider, '| active =', st.magBtn);
    console.log('  readout:', st.readout);
    console.log('  errors :', exceptions.length ? JSON.stringify(exceptions) : 'NONE');
    console.log('  VERDICT:', ok ? 'PASS' : 'FAIL');

    if (label.startsWith('http')) {
      console.log('\n=== 垂直放大倍率（连续可调） ===');
      await cap('view_demo');
      const demo = JSON.parse(await js(uiState) || '{}');
      console.log('  [默认]', demo.out, '| slider =', demo.slider, '| active =', demo.magBtn);
      await js("(()=>{const e=document.getElementById('exag');e.value='50';e.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await sleep(1200);
      const mid = JSON.parse(await js(uiState) || '{}');
      console.log('  [滑块 v=50]', mid.out, '| slider =', mid.slider, '| active =', mid.magBtn);
      await cap('view_mid');
      await js("(()=>{const e=document.getElementById('exag');e.value='76';e.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await sleep(1200);
      const low = JSON.parse(await js(uiState) || '{}');
      console.log('  [滑块 v=76]', low.out, '（推荐低夸张档）');
      await cap('view_lowmag');
      await js("document.querySelector('[data-mag=\"1\"]').click()");
      await sleep(1600);
      const real = JSON.parse(await js(uiState) || '{}');
      console.log('  [真实 1:1]', real.out, '| slider =', real.slider, '| active =', real.magBtn);
      console.log('  hint    :', real.hint);
      await cap('view_real');
      // 1:1 下滚轮放大到局部 + 侧视，验证提示里的建议是否成立
      await js("document.querySelector('[data-view=low]').click()");
      await sleep(1400);
      await js("(()=>{const c=document.getElementById('cv');for(let i=0;i<26;i++)c.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true,cancelable:true}));})()");
      await sleep(2400);
      await cap('view_real_zoom');
      await js("document.querySelector('[data-view=tilt]').click()");
      await sleep(1000);
      await js("document.querySelector('[data-mag=\"200\"]').click()");
      await sleep(1400);
      const back = JSON.parse(await js(uiState) || '{}');
      console.log('  [恢复默认]', back.out, '| slider =', back.slider, '| active =', back.magBtn);
      const sw = real.out === '1 : 1' && real.magBtn === '1' && real.slider === '0' &&
                 back.out === '200×' && back.magBtn === '200' &&
                 mid.out !== demo.out && exceptions.length === 0;
      console.log('  VERDICT :', sw ? 'PASS' : 'FAIL');

      console.log('\n=== 左键拖拽方向 ===');
      const before = await js(labelAvgX);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 700, y: 450, button: 'left', buttons: 1, clickCount: 1 });
      for (const x of [740, 780, 820, 860])
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: 450, button: 'left', buttons: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 860, y: 450, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(1800);
      const after = await js(labelAvgX);
      console.log('  鼠标向右拖 160px → 地名平均 x：', before, '→', after, '（位移', (after - before).toFixed(2), 'px）');
      console.log('  errors  :', exceptions.length ? JSON.stringify(exceptions) : 'NONE');
      console.log('  VERDICT :', Math.abs(after - before) > 1 && exceptions.length === 0 ? 'PASS（旋转已生效）' : 'FAIL');
      await cap('view_drag');
    }
  }

  ws.close();
  child.kill();
  process.exit(0);
})().catch(e => { console.error('ERROR', e.message); child.kill(); process.exit(1); });
