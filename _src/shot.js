/* 用 CDP 抓取真实渲染帧（仅供开发验证） */
const { spawn } = require('child_process');
const fs = require('fs');

const DIR = 'C:/Users/a/WorkBuddy/2026-12-03-14-47-44/china-sandbox/_src';
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9333;
const OUT = DIR + '/shot_cdp.png';

const child = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader',
  '--no-first-run', '--no-default-browser-check',
  '--user-data-dir=' + DIR + '/edge-cdp',
  '--remote-debugging-port=' + PORT,
  '--window-size=1440,900', 'about:blank'
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  let pages = null;
  for (let i = 0; i < 50; i++) {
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
  };
  const send = (method, params = {}) => new Promise(res => {
    const id = ++seq; waiting.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://127.0.0.1:8765/index.html?cdp=' + Date.now() });
  await sleep(7000);
  const cap = async name => {
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    if (!r.result || !r.result.data) throw new Error('capture failed: ' + name);
    const p = DIR + '/' + name + '.png';
    fs.writeFileSync(p, Buffer.from(r.result.data, 'base64'));
    console.log('saved', name, fs.statSync(p).size, 'bytes');
  };
  const js = expr => send('Runtime.evaluate', { expression: expr, returnByValue: true });

  await cap('view_main');
  await js("document.querySelector('[data-view=top]').click()");
  await sleep(2800);
  await cap('view_top');
  await js("(()=>{const e=document.getElementById('exag');e.value='2.0';e.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-scheme=natural]').click();})()");
  await sleep(2200);
  await cap('view_natural');
  const diag = await js("JSON.stringify({exag:document.getElementById('exagVal').textContent,scheme:document.querySelector('[data-scheme].on').dataset.scheme,labels:document.querySelectorAll('.lb').length,legend:document.querySelectorAll('#legend .lg').length,inset:document.querySelectorAll('#southSea *').length})");
  console.log('DIAG', diag.result && diag.result.result && diag.result.result.value);
  ws.close();
  child.kill();
  process.exit(0);
})().catch(e => { console.error('ERROR', e.message); child.kill(); process.exit(1); });
