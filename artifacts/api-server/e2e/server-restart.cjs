// Usage: CONTAINER=pylearn-test BASE=http://localhost:8090 node e2e/server-restart.cjs
// Restarts a LOCAL docker container running the production image (LOCAL_AUTH=true),
// or whatever RESTART='<shell command>' restarts.
// Server restart during a lesson (= a deploy): the page must notice, reconnect and Run again.
const { chromium } = require('playwright-core');
const { execSync } = require('child_process');
const BASE = process.env.BASE || 'http://localhost:8090';
if (/fly\.dev/.test(BASE)) { console.error('Refusing to run against production.'); process.exit(1); }
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  await page.goto(BASE + '/api/login');
  await page.evaluate(async () => {
    const post = (path, type, body) => fetch(path, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', 'x-session-type': type }, body: JSON.stringify(body) });
    const d = new Date(); // today's AI privacy check is done
    localStorage.setItem('pylearn-ai-privacy-check:teacher-demo', `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`);
    await post('/api/admin/demo-workspace/setup', 'admin', {});
    await post('/api/files', 'student', { filename: 'demo.py', content: '' }); // 409 when it is there already
  });
  await page.goto(BASE + '/admin/demo-workspace');
  await page.getByText('demo.py').first().click({ timeout: 60000 });
  await page.locator('.monaco-editor').first().click();
  await page.keyboard.press('Control+A'); await page.keyboard.press('Delete');
  await page.evaluate(() => navigator.clipboard.writeText("import time\nfor i in range(100):\n    print('tick', i)\n    time.sleep(0.5)\n"));
  await page.keyboard.press('Control+V');
  await page.getByRole('button', { name: /^Ausführen$/ }).click();
  await page.waitForTimeout(3000);
  const t0 = Date.now();
  execSync(process.env.RESTART || `docker restart -t 10 ${process.env.CONTAINER || 'pylearn-test'}`, { stdio: 'ignore' });
  console.log('restart took', Date.now() - t0, 'ms');
  const out = () => page.evaluate(() => [...document.querySelectorAll('.xterm-rows')].map(e => e.innerText).join('\n'));
  // The running program is gone: the UI must not stay stuck on "Stop"
  await page.getByRole('button', { name: /^Ausführen$/ }).waitFor({ timeout: 60000 });
  console.log('PASS | UI back to Run after restart |', Date.now() - t0, 'ms');
  console.log('terminal tail:', (await out()).split('\n').filter(Boolean).slice(-3).join(' / '));
  // Another program, so its output cannot be mistaken for what was on the screen before.
  await page.locator('.monaco-editor').first().click();
  await page.keyboard.press('Control+A'); await page.keyboard.press('Delete');
  await page.keyboard.type("print('tock')");
  let ok = false;
  for (let i = 0; i < 30 && !ok; i++) {
    await page.getByRole('button', { name: /^Ausführen$/ }).click().catch(() => {});
    await page.waitForTimeout(2000);
    ok = /tock/.test(await out());
  }
  console.log(ok ? 'PASS' : 'FAIL', '| Run works after restart |', Date.now() - t0, 'ms');
  await page.screenshot({ path: (process.env.OUT || '.') + '/restart.png' });
  await browser.close();
})().catch(e => { console.error('SCRIPT ERROR', e.message); process.exit(2); });
