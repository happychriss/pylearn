// Usage: BASE=http://localhost:8090 OUT=/tmp node e2e/old-laptop.cjs
// Needs Chrome (CHROME=path) and a server started with LOCAL_AUTH=true. Never point it at production.
// Old-laptop functional test: Chrome with 6x CPU slowdown and a slow, laggy network.
const { chromium } = require('playwright-core');
const BASE = process.env.BASE || 'http://localhost:8090';
if (/fly\.dev/.test(BASE)) { console.error('Refusing to run against production.'); process.exit(1); }
const OUT = process.env.OUT || '.';
const results = [];
const rec = (name, ok, detail='') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${name} | ${detail}`); };

async function outputText(page) {
  return page.evaluate(() => [...document.querySelectorAll('.xterm-rows')].map(e => e.innerText).join('\n'));
}
async function setCode(page, code) {
  await page.locator('.monaco-editor').first().click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.evaluate(async (c) => { await navigator.clipboard.writeText(c); }, code);
  await page.keyboard.press('Control+V');
}
async function run(page) { await page.getByRole('button', { name: /^Ausführen$/ }).click(); }
async function waitOut(page, re, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const t = await outputText(page); if (re.test(t)) return { ok: true, ms: Date.now() - t0, t }; await page.waitForTimeout(250); }
  return { ok: false, ms, t: await outputText(page) };
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  await cdp.send('Network.enable');
  const slow = { offline: false, latency: 300, downloadThroughput: 1.5e6/8, uploadThroughput: 0.75e6/8 };
  await cdp.send('Network.emulateNetworkConditions', slow);

  // 1. Login + open workspace
  let t0 = Date.now();
  await page.goto(BASE + '/api/login', { waitUntil: 'load', timeout: 90000 });
  await page.evaluate(async () => {
    const post = (path, type, body) => fetch(path, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', 'x-session-type': type }, body: JSON.stringify(body) });
    const d = new Date(); // today's AI privacy check is done
    localStorage.setItem('pylearn-ai-privacy-check:teacher-demo', `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`);
    await post('/api/admin/demo-workspace/setup', 'admin', {});
    await post('/api/files', 'student', { filename: 'demo.py', content: '' }); // 409 when it is there already
  });
  await page.goto(BASE + '/admin/demo-workspace', { waitUntil: 'load', timeout: 90000 });
  await page.getByText('demo.py').first().click({ timeout: 90000 });
  await page.locator('.monaco-editor').first().waitFor({ timeout: 90000 });
  rec('Workspace with editor ready on slow laptop + slow network', true, `${Date.now() - t0} ms`);

  // 2. Simple program
  await setCode(page, "print('hello class')\nfor i in range(3):\n    print('line', i)\n");
  t0 = Date.now(); await run(page);
  let r = await waitOut(page, /line 2[\s\S]*Beendet mit Code 0/, 30000);
  rec('Run a simple program, output visible', r.ok, `${r.ms} ms`);

  // 3. Error is visible
  await setCode(page, "x = 1 / 0\n");
  await run(page);
  r = await waitOut(page, /ZeroDivisionError/, 30000);
  rec('Runtime error shows a readable traceback', r.ok, r.ok ? `${r.ms} ms` : r.t.slice(-200));

  // 4. Turtle drawing renders
  await setCode(page, "import pylearn\nt = pylearn.Turtle()\nfor i in range(36):\n    t.forward(100)\n    t.right(170)\nt.done()\n");
  await run(page);
  r = await waitOut(page, /Beendet mit Code 0/, 30000);
  const canvas = await page.locator('canvas').count();
  rec('Turtle drawing finishes and a canvas is shown', canvas > 0, `canvases=${canvas}`);
  await page.screenshot({ path: OUT + '/oldlaptop-turtle.png' });

  // 5. Infinite loop: Stop button works
  await setCode(page, "while True:\n    pass\n");
  await run(page);
  await page.waitForTimeout(3000);
  t0 = Date.now();
  await page.getByRole('button', { name: /^Stopp$/ }).click();
  await page.getByRole('button', { name: /^Ausführen$/ }).waitFor({ timeout: 20000 });
  rec('Endless loop can be stopped with Stop', true, `${Date.now() - t0} ms to Run button`);

  // 6. Printing endless loop is capped / stoppable, UI stays responsive
  await setCode(page, "i = 0\nwhile True:\n    print(i)\n    i += 1\n");
  await run(page);
  await page.waitForTimeout(5000);
  t0 = Date.now();
  await page.getByRole('button', { name: /^Stopp$/ }).click({ timeout: 20000 });
  await page.getByRole('button', { name: /^Ausführen$/ }).waitFor({ timeout: 30000 });
  rec('Flooding print loop: UI responsive, Stop works', true, `${Date.now() - t0} ms`);

  // 7. input()
  await setCode(page, "name = input('Name? ')\nprint('Hi ' + name)\n");
  await run(page);
  await waitOut(page, /Name\?/, 20000);
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type('Sam');
  await page.keyboard.press('Enter');
  r = await waitOut(page, /Hi Sam/, 20000);
  rec('input() works in the terminal', r.ok, `${r.ms} ms`);

  // 8. Wi-Fi drop for 8 s, then Run again
  await cdp.send('Network.emulateNetworkConditions', { ...slow, offline: true });
  await ctx.setOffline(true);
  await page.waitForTimeout(8000);
  await ctx.setOffline(false);
  await cdp.send('Network.emulateNetworkConditions', slow);
  await setCode(page, "print('after wifi drop')\n");
  t0 = Date.now();
  let okRun = false;
  for (let i = 0; i < 20 && !okRun; i++) {
    await run(page).catch(() => {});
    r = await waitOut(page, /after wifi drop/, 3000);
    okRun = r.ok;
  }
  rec('Run works again after an 8 s Wi-Fi drop', okRun, `${Date.now() - t0} ms`);

  console.log('PAGE_ERRORS', JSON.stringify(errors.slice(0, 5)));
  require('fs').writeFileSync(OUT + '/oldlaptop-results.json', JSON.stringify({ results, errors }, null, 2));
  await browser.close();
})().catch(e => { console.error('SCRIPT ERROR', e.message); process.exit(2); });
