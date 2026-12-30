// What children and teachers really click and type in a lesson, including the mistakes: see the check names below.
// Usage: pnpm --filter @workspace/pylearn build && pnpm --filter @workspace/api-server build
//        DATABASE_URL=postgres://user:password@localhost/testdb node artifacts/api-server/e2e/lesson-clicks.cjs
// Starts its own server on PORT (default 8097), a pretend AI provider (no costs) and a switchable
// connection to the database. Needs Chrome (CHROME=path). Only for a local test database.
const net = require('node:net');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright-core');

if (!process.env.DATABASE_URL || /fly|flycast|internal/.test(process.env.DATABASE_URL)) { console.error('Set DATABASE_URL to a local test database.'); process.exit(1); }
const PORT = Number(process.env.PORT || 8097);
const BASE = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, step = 50) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(step); }
}
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${detail === '' ? '' : ` | ${detail}`}`); };

// ── Database connection that can go away ─────────────────────────────────────
const dbUrl = new URL(process.env.DATABASE_URL);
const dbLink = { up: true, sockets: new Set() };
const dbProxy = net.createServer((a) => {
  dbLink.sockets.add(a);
  a.on('error', () => {}); a.on('close', () => dbLink.sockets.delete(a));
  if (!dbLink.up) return; // accepted, but nobody answers: a machine that is starting
  const b = net.connect(Number(dbUrl.port || 5432), dbUrl.hostname);
  b.on('error', () => a.destroy()); b.on('close', () => a.destroy()); a.on('close', () => b.destroy());
  a.pipe(b); b.pipe(a);
});
const dbDown = () => { dbLink.up = false; dbLink.sockets.forEach((s) => s.destroy()); };
const dbUp = () => { dbLink.up = true; dbLink.sockets.forEach((s) => s.destroy()); };

// ── Pretend AI provider ──────────────────────────────────────────────────────
const ai = { answer: 'Hallo', slow: 0, sent: 0, closedEarly: false };
const aiServer = http.createServer((req, res) => {
  req.resume();
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  const parts = ai.slow ? Array.from({ length: 60 }, (_, i) => `Teil${i} `) : [ai.answer];
  let done = false;
  res.on('close', () => { if (!done) ai.closedEarly = true; });
  (async () => {
    for (const p of parts) { if (res.destroyed) return; send({ content: p }); ai.sent++; if (ai.slow) await sleep(ai.slow); }
    send({}, 'stop'); done = true; res.end('data: [DONE]\n\n');
  })();
});

const cookieOf = (res, name) => res.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
const headers = (sid) => ({ 'content-type': 'application/json', cookie: sid.admin ? `sid=${sid.admin}` : `sid_student=${sid.student}`, 'x-session-type': sid.admin ? 'admin' : 'student' });
const api = (p, sid, body, method = body ? 'POST' : 'GET') => fetch(`${BASE}/api${p}`, { method, headers: headers(sid), body: body && JSON.stringify(body) });
const login = (kid) => fetch(`${BASE}/api/auth/student-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ displayName: kid.displayName, pin: kid.pin }) });

(async () => {
  await new Promise((r) => dbProxy.listen(0, r));
  await new Promise((r) => aiServer.listen(0, r));
  const viaProxy = new URL(dbUrl); viaProxy.hostname = '127.0.0.1'; viaProxy.port = String(dbProxy.address().port);
  const uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'pylearn-lesson-'));
  const server = spawn(process.execPath, [path.join(__dirname, '../dist/index.cjs')], {
    env: {
      ...process.env, DATABASE_URL: viaProxy.href, PORT: String(PORT), LOCAL_AUTH: 'true', NODE_ENV: 'production', APP_URL: BASE, UPLOAD_DIR: uploads,
      AI_INTEGRATIONS_OPENAI_API_KEY: 'test', AI_INTEGRATIONS_OPENAI_BASE_URL: `http://127.0.0.1:${aiServer.address().port}/v1`,
    },
    stdio: ['ignore', process.env.VERBOSE ? 'inherit' : 'ignore', process.env.VERBOSE ? 'inherit' : 'ignore'],
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--no-sandbox'] });
  try {
    if (!await until(() => fetch(`${BASE}/api/healthz`).then((r) => r.ok, () => false), 15_000)) throw new Error('server did not start (did you build it?)');
    const admin = { admin: cookieOf(await fetch(`${BASE}/api/login`, { redirect: 'manual' }), 'sid') };
    await api('/admin/ai-config', admin, { mode: 'off', provider: 'openai' }, 'PUT');
    const group = await (await api('/admin/student-groups', admin, { name: `klicks-${Date.now()}`, count: 15, aiCredits: 5 })).json();
    const kids = group.students;

    // ── Login ────────────────────────────────────────────────────────────────
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, permissions: ['clipboard-read', 'clipboard-write'] });
    ctx.setDefaultTimeout(10_000);
    let page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => { if (e.message !== 'Canceled') errors.push(e.message); });
    const kid = kids[0];
    await page.goto(BASE);
    await page.getByPlaceholder(/Name/).first().fill(kid.displayName);
    await page.keyboard.press('Enter');
    const wrong = kid.pin.slice(0, 3) + String((Number(kid.pin[3]) + 1) % 10) + kid.pin.slice(4);
    await page.keyboard.type(wrong, { delay: 20 });
    await page.getByText('Name oder Geheimcode ist falsch').waitFor();
    check('Enter after the name leads to the PIN, and a full PIN is sent by itself', true);
    await page.locator('input[inputmode=numeric]').nth(3).click();
    await page.keyboard.type(kid.pin[3]);
    check('Correcting one digit logs in with the PIN on the screen', await page.waitForURL('**/workspace', { timeout: 5000 }).then(() => true, () => false));

    const student = { student: (await ctx.cookies()).find((c) => c.name === 'sid_student').value };
    const newFile = async (filename, content) => (await api('/files', student, { filename, content })).json();
    const files = {};
    const programs = {
      'frage.py': "n = input('Wie alt? ')\nprint('alt:', n)\n",
      'lang.py': "import time\nfor i in range(200):\n    print('Zahl', i)\n    time.sleep(0.2)\n",
      'punkt.py': "import pylearn\nt = pylearn.Turtle()\nt.dot(-5)\nfor i in range(9):\n    t.dot(30 - i * 5)\nt.done()\npylearn.display('Punkte:', 10)\nprint('fertig')\n",
      'halb.py': "import pylearn\nt = pylearn.Turtle()\nt.forward(50)\nt.done()\nprint(1 / 0)\n",
      'bildfrage.py': "import pylearn\nt = pylearn.Turtle()\nt.forward(50)\nt.done()\nx = input('Weiter? ')\nprint('ok', x)\n",
      'rätsel.py': "WORT = 'rätselwort'\n",
      'größe.py': "import rätsel\nprint('größe', rätsel.WORT)\n",
      'grüße.py': "print('das ist grüße')\n",
      'netz.py': "import socket\ntry:\n    socket.create_connection(('127.0.0.1', " + PORT + "), 2)\n    print('offen')\nexcept OSError:\n    print('zu')\n",
      'szene.py': "from pylearn import *\nscene('forest')\nshow_text('score', 'Punkte: 10', x=10, y=10)\nsay('Es war einmal')\nprint('fertig')\n",
      'figur.py': "from pylearn import *\nscene('cave')\na = ask('Wohin?')\nsay('nach ' + a)\nprint('Antwort', a)\n",
    };
    for (const [name, content] of Object.entries(programs)) files[name] = await newFile(name, content);
    check('A second file with the same name is refused', (await api('/files', student, { filename: 'frage.py', content: '' })).status === 409);

    // ── Run, Stop and the console ────────────────────────────────────────────
    const run = () => page.getByRole('button', { name: /^Ausführen$/ });
    const stop = () => page.getByRole('button', { name: /^Stopp$/ });
    const text = () => page.evaluate(() => [...document.querySelectorAll('.xterm-rows')].map((e) => e.innerText.replace(/\u00a0/g, ' ')).join('\n'));
    const shows = async (re, ms = 6000) => !!await until(async () => re.test(await text()), ms);
    const pick = (name) => page.getByText(name, { exact: true }).first().click();
    await page.reload();
    await run().waitFor();
    await page.getByText('frage.py', { exact: true }).first().click();
    const early = Date.now();
    await run().click();
    check('Run works right after the page has loaded', await shows(/Wie alt\?/), `${Date.now() - early} ms`);
    await page.keyboard.type('12', { delay: 20 });
    await page.keyboard.press('Enter');
    check('An answer typed right after Run goes to the program', await shows(/alt: 12/));

    await sleep(600);
    await run().click(); await shows(/Wie alt\?/);
    await page.evaluate(() => navigator.clipboard.writeText('dreizehn'));
    await page.keyboard.press('Control+V');
    await page.keyboard.press('ArrowLeft'); await page.keyboard.press('Control+S'); await page.keyboard.press('Enter');
    check('Pasting into the console works, arrows and Ctrl+S do no harm', await shows(/alt: dreizehn\s/), (await text()).trim().split('\n').slice(-2).join(' / '));
    const row = await page.locator('.xterm-rows > div', { hasText: 'alt: dreizehn' }).last().boundingBox();
    await page.mouse.dblclick(row.x + 60, row.y + row.height / 2);
    await page.keyboard.press('Control+C');
    const copied = await until(async () => { const c = await page.evaluate(() => navigator.clipboard.readText()); return /alt|dreizehn/.test(c) && c.length < 12 ? c : null; }, 2000);
    check('Ctrl+C copies the selected text of the console', copied !== null && copied !== undefined, copied);

    await pick('lang.py');
    await sleep(600);
    await run().dblclick();
    await sleep(700);
    check('A double click on Run keeps the program running', await stop().isVisible() && await shows(/Zahl 2/));
    await page.getByRole('button', { name: 'Vollbild' }).click(); await sleep(500);
    await page.getByRole('button', { name: /Vollbild/ }).first().click(); await sleep(300);
    check('Code in fullscreen and back: the console keeps its text', /Zahl 1\b/.test(await text()));
    await page.reload();
    check('After a reload a running program can be stopped', await stop().waitFor({ timeout: 8000 }).then(() => true, () => false));
    await stop().click(); await run().waitFor();
    await pick('lang.py'); await sleep(600);
    await run().click(); await shows(/Zahl 3/); await stop().click();
    await sleep(520); await run().click();
    await sleep(800);
    check('Stop and Run again: the new run has a Stop button', await stop().isVisible() && await shows(/Zahl 2/));
    const second = await ctx.newPage();
    await second.goto(`${BASE}/workspace`);
    check('A second tab knows about the running program', await second.getByRole('button', { name: /^Stopp$/ }).waitFor({ timeout: 8000 }).then(() => true, () => false));
    await second.close();
    await stop().click(); await sleep(600);

    // ── Odd programs ─────────────────────────────────────────────────────────
    const runFile = async (name, re, ms) => { await pick(name); await sleep(550); await run().click(); return shows(re, ms); };
    await runFile('punkt.py', /fertig/); await sleep(400);
    check('A negative dot and a wrong display() leave the page standing', await run().isVisible() && await page.getByText('Punkte:', { exact: true }).isVisible());
    check('Names with umlauts: the right program runs and can import', await runFile('größe.py', /größe rätselwort/), (await text()).trim().slice(-80));
    const consoleHeight = () => page.evaluate(() => document.querySelector('.xterm').getBoundingClientRect().height && document.querySelector('.xterm').parentElement.parentElement.getBoundingClientRect().height);
    await runFile('halb.py', /ZeroDivisionError/); await sleep(400);
    check('An error after a drawing is visible', await consoleHeight() > 100);
    await runFile('bildfrage.py', /Weiter\?/); await sleep(900);
    check('A question after a drawing is visible', await consoleHeight() > 100);
    await page.keyboard.type('ja'); await page.keyboard.press('Enter');
    check('... and can be answered at once', await shows(/ok ja/));
    if (process.getuid?.() === 0) check('A program cannot reach the network', await runFile('netz.py', /zu/));
    await runFile('szene.py', /fertig/); await sleep(500);
    const box = async (s) => page.getByText(s, { exact: true }).first().boundingBox();
    const [score, story] = [await box('Punkte: 10'), await box('Es war einmal')];
    check('The score stays readable above the story', score.y + score.height <= story.y + 2, `${Math.round(score.y + score.height)} <= ${Math.round(story.y)}`);
    await runFile('figur.py', /./, 300);
    await page.getByPlaceholder(/Antwort/).waitFor(); await sleep(200);
    await page.keyboard.type('links'); await page.keyboard.press('Enter');
    check('ask() takes the answer without a click', await page.getByText('nach links').waitFor({ timeout: 5000 }).then(() => true, () => false));

    // ── Files ────────────────────────────────────────────────────────────────
    await page.locator('h2:has-text("Dateien") + button, h2:has-text("Programme") + button').first().click();
    await page.getByRole('dialog').getByRole('textbox').fill('neu');
    const t0 = Date.now();
    await page.keyboard.press('Enter');
    await page.getByText('neu.py', { exact: true }).first().waitFor();
    check('A new file is there at once', Date.now() - t0 < 1500, `${Date.now() - t0} ms`);

    // ── Help ─────────────────────────────────────────────────────────────────
    await runFile('halb.py', /ZeroDivisionError/);
    for (let i = 0; i < 4; i++) { await page.getByRole('button', { name: 'Hilfe' }).first().click(); await sleep(120); }
    await sleep(300);
    const open = (await (await api('/help-requests', admin)).json()).filter((r) => r.userId === kid.id);
    check('Clicking for help four times is one request', open.length === 1, `${open.length}`);
    const tctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    await tctx.addCookies([{ name: 'sid', value: admin.admin, url: BASE }]);
    const teacher = await tctx.newPage();
    const teacherErrors = []; teacher.on('pageerror', (e) => { if (e.message !== 'Canceled') teacherErrors.push(e.message); });
    await teacher.goto(`${BASE}/admin/student/${kid.id}`);
    const seen = await until(() => teacher.evaluate(() => /ZeroDivisionError/.test(document.querySelector('.xterm-rows')?.innerText ?? '') && !!document.querySelector('canvas')), 6000);
    check('A teacher who joins sees the error and the drawing', !!seen);
    await page.keyboard.press('Escape');
    await runFile('figur.py', /./, 200);
    await teacher.getByRole('paragraph').filter({ hasText: 'Wohin?' }).waitFor();
    check('The watching teacher gets no dead answer field', await teacher.getByPlaceholder(/Antwort/).count() === 0);
    await sleep(600); await stop().click();

    // ── AI ───────────────────────────────────────────────────────────────────
    const ask = (message, sid = student) => api('/ai/chat', sid, { message, fileContext: "print('mein Programm')\n", filename: 'a.py' }).then((r) => r.text());
    await api('/admin/ai-config', admin, { mode: 'agent' }, 'PUT');
    for (const old of ['""', '"  "', 'null']) {
      ai.answer = `Gern.\n---SUGGESTION---\n{"explanation":"x","changes":[{"old_text":${old},"new_text":"y"}]}\n---END_SUGGESTION---`;
      await Promise.race([ask('hallo'), sleep(3000)]);
    }
    check('A useless AI proposal does not stop the server', await Promise.race([fetch(`${BASE}/api/healthz`).then((r) => r.ok), sleep(3000)]) === true);
    ai.answer = 'So geht es:\n```python\nfor i in range(3):\n    print(i)\n```\nProbier es aus!';
    const example = await ask('Wie geht eine Schleife?');
    check('A short example is not offered as the new program', !/"type":"suggestion"/.test(example));
    await api(`/admin/students/${kid.id}/credits`, admin, { aiCredits: 1 }, 'PATCH');
    await page.reload();
    await page.getByText('Verstanden').or(page.getByRole('button', { name: /Los|Weiter|Alles klar/ })).first().click({ timeout: 4000 }).catch(() => {});
    ai.answer = '## Antwort\nDas ist **fett** gemeint.';
    const field = page.getByPlaceholder(/KI|Frag/).last();
    if (!await field.isVisible().catch(() => false)) await page.locator('header button:has(svg.lucide-message-square)').click();
    await field.fill('Hallo?'); await field.press('Enter');
    await page.getByText('fett', { exact: true }).waitFor();
    check('The credits on the screen are right after the last question', await page.getByText('Kein Guthaben').first().waitFor({ timeout: 3000 }).then(() => true, () => false));
    await page.locator('header button:has(svg.lucide-message-square)').click(); await sleep(200);
    await page.locator('header button:has(svg.lucide-message-square)').click();
    check('Closing the AI panel keeps the conversation', await page.getByText('fett', { exact: true }).isVisible());
    await api(`/admin/students/${kid.id}/credits`, admin, { aiCredits: 5 }, 'PATCH');
    ai.slow = 100; ai.sent = 0; ai.closedEarly = false;
    const abort = new AbortController();
    const left = fetch(`${BASE}/api/ai/chat`, { method: 'POST', headers: headers(student), body: JSON.stringify({ message: 'lang' }), signal: abort.signal }).then((r) => r.text()).catch(() => {});
    await sleep(800); abort.abort(); await left; await sleep(1200);
    check('An answer nobody waits for is stopped', ai.closedEarly && ai.sent < 20, `${ai.sent} of 60 parts`);
    ai.slow = 0;
    await api('/admin/ai-config', admin, { provider: 'anthropic', apiKey: 'sk-test' }, 'PUT');
    const other = await (await api('/admin/ai-config', admin, { provider: 'gemini' }, 'PUT')).json();
    check('Another AI provider never gets the key of the old one', other.apiKey === null || other.apiKey === undefined, String(other.apiKey));
    await api('/admin/ai-config', admin, { provider: 'openai', mode: 'off' }, 'PUT');

    // ── Database away ────────────────────────────────────────────────────────
    await page.goto(`${BASE}/workspace`); await run().waitFor();
    dbDown();
    const down = Date.now();
    const answer = fetch(`${BASE}/api/auth/user`, { headers: headers(student) }).then((r) => r.status);
    const staticMs = await fetch(BASE, { headers: headers(student) }).then((r) => r.text()).then(() => Date.now() - down);
    check('The page itself loads without the database', staticMs < 1000, `${staticMs} ms`);
    const logins = kids.map((k) => login(k).then((r) => r.status));
    await sleep(8000); dbUp();
    const statuses = await Promise.all(logins);
    check('A whole class can log in while the database wakes up (8 s)', statuses.every((s) => s === 200), statuses.join(' '));
    check('A slow database does not look like a logout', await answer === 200 && await run().isVisible(), `${await answer}`);

    // ── Logout ───────────────────────────────────────────────────────────────
    await pick('grüße.py'); await sleep(500);
    await ctx.setOffline(true);
    await page.locator('.view-line').first().click(); await page.keyboard.press('End');
    await page.keyboard.type(' # ganz neu', { delay: 10 });
    const asked = new Promise((r) => page.once('dialog', async (d) => { await d.dismiss(); r(true); }));
    await page.getByTitle('Abmelden').click();
    check('Logging out with unsaved typing asks first', await Promise.race([asked, sleep(6000).then(() => false)]));
    await ctx.setOffline(false);
    const kept = await until(async () => /ganz neu/.test((await (await api(`/files/${files['grüße.py'].id}`, student)).json()).content), 12_000, 300);
    check('... and the typing is saved when the connection is back', !!kept);
    check('No errors in the browser consoles', errors.length + teacherErrors.length === 0, [...errors, ...teacherErrors].slice(0, 3).join(' / '));
  } catch (e) {
    failed++;
    console.error('SCRIPT ERROR', e.message);
    if (process.env.SHOT) for (const c of browser.contexts()) for (const [i, p] of c.pages().entries()) await p.screenshot({ path: `${process.env.SHOT}-${i}.png` }).catch(() => {});
  } finally {
    await browser.close();
    server.kill('SIGKILL');
    fs.rmSync(uploads, { recursive: true, force: true });
    dbProxy.close(); aiServer.close(); dbDown();
  }
  console.log(failed ? `${failed} FAILED` : 'ALL PASS');
  process.exit(failed ? 1 : 0);
})();
