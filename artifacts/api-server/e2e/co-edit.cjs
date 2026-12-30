// Co-editing test: a teacher and a student edit the same programs in real browsers, on purpose too fast.
// Usage: pnpm --filter @workspace/pylearn build && pnpm --filter @workspace/api-server build
//        DATABASE_URL=postgres://... node artifacts/api-server/e2e/co-edit.cjs [scenario ...]
// Starts its own server (production build, LOCAL_AUTH) on PORT (default 8095), so it can also restart and
// kill it. Each browser gets its own slow network (LATENCY ms each way, default 60) that can be cut.
// Needs Chrome (CHROME=path). Only ever use it with a local test database
// (it creates student accounts and switches the AI off).
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright-core');

const PORT = Number(process.env.PORT || 8095);
const BASE = `http://localhost:${PORT}`;
const LATENCY = Number(process.env.LATENCY || 60);
const ONLY = process.argv.slice(2);
if (/fly|flycast|internal/.test(process.env.DATABASE_URL || 'fly')) { console.error('Set DATABASE_URL to a local test database.'); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, step = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await sleep(step);
  }
}

// ── Server ───────────────────────────────────────────────────────────────────
let server = null;
async function startServer() {
  server = spawn(process.execPath, [path.join(__dirname, '../dist/index.cjs')], {
    env: { ...process.env, PORT: String(PORT), LOCAL_AUTH: 'true', NODE_ENV: 'production', APP_URL: BASE },
    stdio: ['ignore', 'ignore', process.env.VERBOSE ? 'inherit' : 'ignore'],
  });
  const up = await until(() => fetch(`${BASE}/api/healthz`).then((r) => r.ok, () => false), 15_000);
  if (!up) throw new Error('server did not start (did you build it?)');
}
async function stopServer(signal) {
  const gone = new Promise((r) => server.once('exit', r));
  server.kill(signal);
  await gone;
}

// ── Network: a TCP proxy per browser ─────────────────────────────────────────
function slowNetwork() {
  const link = { up: true, latency: LATENCY, sockets: new Set() };
  const pipe = (from, to) => {
    let last = 0;
    const waiting = [];
    from.on('data', (d) => {
      last = Math.max(last, Date.now() + link.latency * (0.5 + Math.random()));
      waiting.push(d);
      // Every timer sends the oldest chunk, so the order stays right whichever timer fires first.
      setTimeout(() => { const next = waiting.shift(); if (!to.destroyed) to.write(next); }, last - Date.now());
    });
    from.on('close', () => setTimeout(() => to.destroy(), link.latency * 2));
    from.on('error', () => {});
  };
  const srv = net.createServer((a) => {
    if (!link.up) { a.destroy(); return; }
    const b = net.connect(PORT, '127.0.0.1');
    for (const s of [a, b]) { s.setNoDelay(true); link.sockets.add(s); s.on('close', () => link.sockets.delete(s)); }
    pipe(a, b); pipe(b, a);
  });
  link.cut = () => { link.up = false; link.sockets.forEach((s) => s.destroy()); };
  link.restore = () => { link.up = true; };
  link.close = () => { link.cut(); srv.close(); };
  return new Promise((r) => srv.listen(0, () => { link.url = `http://localhost:${srv.address().port}`; r(link); }));
}

// ── People ───────────────────────────────────────────────────────────────────
const cookieOf = (res, name) => res.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith(`${name}=`)).slice(name.length + 1);
let teacherSid;
const api = (p, sid, body, method = body ? 'POST' : 'GET') => fetch(`${BASE}/api${p}`, {
  method,
  headers: { 'content-type': 'application/json', cookie: sid.admin ? `sid=${sid.admin}` : `sid_student=${sid.student}`, 'x-session-type': sid.admin ? 'admin' : 'student' },
  body: body && JSON.stringify(body),
});

const LINES = ['alpha', 'bravo', 'charlie', 'delta', 'echo'];
const program = (n) => LINES.map((l) => `# ${l}${n} `).join('\n') + `\nprint("run${n}")\n`;

async function newStudent() {
  const res = await api('/admin/student-groups', { admin: teacherSid }, { name: `coedit-${Date.now()}-${Math.random()}`, count: 1, aiCredits: 5 });
  const kid = (await res.json()).students[0];
  const login = await fetch(`${BASE}/api/auth/student-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ displayName: kid.displayName, pin: kid.pin }) });
  const sid = cookieOf(login, 'sid_student');
  for (const f of await (await api('/files', { student: sid })).json()) await api(`/files/${f.id}`, { student: sid }, undefined, 'DELETE');
  const files = [];
  for (let i = 1; i <= 4; i++) files.push(await (await api('/files', { student: sid }, { filename: `prog${i}.py`, content: program(i) })).json());
  return { id: kid.id, sid, files };
}

let browser;
async function open(cookieName, sid, url) {
  const link = await slowNetwork();
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] });
  await ctx.addCookies([{ name: cookieName, value: sid, url: 'http://localhost' }]);
  ctx.setDefaultTimeout(12_000);
  const page = await ctx.newPage();
  const errors = [];
  // Monaco reports "Canceled" when a file is left while it is still working on it.
  page.on('pageerror', (e) => { if (e.message !== 'Canceled') errors.push(e.message); });
  await page.goto(link.url + url);
  const person = {
    page, link, errors,
    close: async () => { await ctx.close(); link.close(); },
    pick: (n) => page.getByText(`prog${n}.py`, { exact: true }).first().click(),
    /**
     * The text on the screen. The test programs are short enough that Monaco renders every line.
     * Long lines are wrapped, so its line ends are not always real ones.
     */
    text: () => page.evaluate(() => [...document.querySelectorAll('.view-lines .view-line')]
      .sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top)).map((l) => l.textContent.replace(/\u00a0/g, ' ')).join('\n')),
    cursorTo: async (word) => {
      await page.locator('.view-line', { hasText: word }).first().click();
      await page.keyboard.press('End');
      await page.keyboard.press('End'); // the first one stops where a long line is wrapped
    },
    type: (s, delay = 25) => page.keyboard.type(s, { delay }),
  };
  await page.getByText('prog1.py', { exact: true }).first().waitFor({ timeout: 20_000 }).catch(async (e) => { if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT }); throw new Error(`${page.url()} did not show the files: ${(await page.innerText('body')).slice(0, 200)}`); });
  return person;
}
const openStudent = async (kid) => {
  const s = await open('sid_student', kid.sid, '/workspace');
  await s.page.locator('.view-line').first().waitFor();
  return s;
};
async function openTeacher(kid, { coEdit = true, file = 1 } = {}) {
  const t = await open('sid', teacherSid, `/admin/student/${kid.id}`);
  t.toggle = () => t.page.locator('#coedit-mode').click();
  if (file) { await t.pick(file); await t.page.locator('.view-line').first().waitFor(); }
  if (coEdit) await t.toggle();
  return t;
}
const saved = async (kid, n) => (await (await api(`/files/${kid.files[n - 1].id}`, { student: kid.sid })).json()).content;

/** Both screens and the database must end up with the same text, and it must hold every expected piece. */
const solid = (text) => text.replace(/\s/g, '');
async function expectSame(kid, n, people, pieces, ms = 9000) {
  let state;
  const ok = await until(async () => {
    const db = (await saved(kid, n)).replace(/\n$/, '');
    const texts = await Promise.all(people.map((p) => p.text()));
    state = { db, texts };
    return texts.every((t) => solid(t) === solid(db)) && pieces.every((p) => db.split(p).length === 2);
  }, ms, 250);
  if (ok) return;
  const all = [['database', state.db], ...state.texts.map((t, i) => [`screen ${i + 1}`, t])];
  throw new Error(all.map(([who, t]) => {
    const bad = pieces.filter((p) => solid(t).split(solid(p)).length !== 2);
    return `${who}: ${bad.length ? `lost or doubled ${JSON.stringify(bad)}` : 'has everything'}\n${t.replace(/^/gm, '      | ')}`;
  }).join('\n    '));
}
const run = (len, ch) => ch.repeat(3) + Array.from({ length: len }, (_, i) => String.fromCharCode(97 + (i % 26))).join('') + ch;

// ── Scenarios ────────────────────────────────────────────────────────────────
const scenarios = {
  async 'teacher types, student only watches'({ kid, both }) {
    const [t, s] = await both();
    await t.cursorTo('bravo1');
    await t.type(run(30, 'T'));
    await expectSame(kid, 1, [t, s], [run(30, 'T')]);
  },
  async 'both type fast at the same time'({ kid, both }) {
    const [t, s] = await both();
    await t.cursorTo('alpha1'); await s.cursorTo('delta1');
    await Promise.all([t.type(run(120, 'T')), s.type(run(120, 'S'))]);
    await expectSame(kid, 1, [t, s], [run(120, 'T'), run(120, 'S')]);
  },
  async 'both type in the same line'({ kid, both }) {
    const [t, s] = await both();
    await t.cursorTo('charlie1'); await s.cursorTo('charlie1');
    await Promise.all([t.type(run(50, 'T')), s.type(run(50, 'S'))]);
    await expectSame(kid, 1, [t, s], [run(50, 'T'), run(50, 'S')]);
  },
  async 'half a second of delay each way, both type wildly'({ kid, both }) {
    const [t, s] = await both();
    t.link.latency = s.link.latency = 500;
    // Different lines, and measure how long the student waits for the teacher's text.
    await t.cursorTo('alpha1'); await s.cursorTo('delta1');
    await sleep(4000);
    const delays = [];
    for (let i = 0; i < 6; i++) {
      await t.type(`Z${i}`, 0);
      const start = Date.now();
      await until(async () => (await s.text()).includes(`Z${i}`), 10_000, 20);
      delays.push(Date.now() - start);
    }
    if (process.env.VERBOSE) console.log(`      student sees the teacher's typing after ${delays.join(', ')} ms`);
    if (Math.max(...delays) > 2_500) throw new Error(`the student waits too long: ${delays.join(', ')} ms`);
    await Promise.all([t.type(run(150, 'T'), 15), s.type(run(150, 'S'), 15)]);
    await expectSame(kid, 1, [t, s], [run(150, 'T'), run(150, 'S')], 20_000);
    // The same place in the same line.
    await t.cursorTo('charlie1'); await s.cursorTo('charlie1');
    await Promise.all([t.type(run(80, 'T'), 15), s.type(run(80, 'S'), 15)]);
    await expectSame(kid, 1, [t, s], [run(80, 'T'), run(80, 'S')], 20_000);
    if (process.env.VERBOSE) console.log(`      ${(await saved(kid, 1)).split('\n')[2]}`);
    // Again, with corrections in between and new lines.
    await t.cursorTo('echo1'); await s.cursorTo('echo1');
    const messy = async (p, ch) => {
      for (let i = 0; i < 8; i++) { await p.type(`${ch}${i}wrong`, 15); for (let k = 0; k < 5; k++) await p.page.keyboard.press('Backspace'); await p.type('ok ', 15); }
    };
    await Promise.all([messy(t, 'T'), messy(s, 'S')]);
    await expectSame(kid, 1, [t, s], ['T', 'S'].flatMap((c) => Array.from({ length: 8 }, (_, i) => `${c}${i}ok`)), 20_000);
    if (process.env.VERBOSE) console.log(`      ${(await saved(kid, 1)).split('\n')[4]}`);
  },
  async 'student types across autosaves on slow Wi-Fi'({ kid, both }) {
    const [t, s] = await both();
    s.link.latency = 400;
    await s.cursorTo('alpha1');
    const parts = [];
    for (let i = 0; i < 4; i++) { const p = `S${i}${run(12, 'S')}`; parts.push(p); await s.type(p, 40); await sleep(2100 + i * 200); }
    const last = `S9${run(40, 'S')}`; parts.push(last);
    await s.type(last, 40);
    await expectSame(kid, 1, [t, s], parts, 12_000);
  },
  async 'student switches files while typing'({ kid, both }) {
    const [t, s] = await both();
    const parts = { 1: [], 2: [], 3: [], 4: [] };
    for (let i = 0; i < 8; i++) {
      const n = (i % 4) + 1;
      await s.pick(n);
      await s.cursorTo(`${LINES[i % 5]}${n}`);
      const p = `S${i}x${run(6, 'S')}`; parts[n].push(p);
      await s.type(p, 5);
    }
    for (const n of [1, 2, 3, 4]) { await t.pick(n); await s.pick(n); await expectSame(kid, n, [t, s], parts[n]); }
  },
  async 'teacher switches files while typing'({ kid, both }) {
    const [t, s] = await both();
    const parts = { 1: [], 2: [], 3: [], 4: [] };
    for (let i = 0; i < 8; i++) {
      const n = (i % 4) + 1;
      await t.pick(n);
      await t.cursorTo(`${LINES[i % 5]}${n}`);
      const p = `T${i}x${run(6, 'T')}`; parts[n].push(p);
      await t.type(p, 5);
    }
    for (const n of [1, 2, 3, 4]) { await t.pick(n); await s.pick(n); await expectSame(kid, n, [t, s], parts[n]); }
  },
  async 'wild clicking on files, co-edit and back'({ kid, both }) {
    const [t, s] = await both();
    await s.cursorTo('echo1');
    const typing = s.type(run(150, 'S'), 30);
    for (let i = 0; i < 20; i++) { await t.pick((i % 4) + 1); if (i % 3 === 0) await t.toggle(); }
    for (let i = 0; i < 3; i++) {
      await t.page.locator('header button').first().click();
      await t.page.goBack();
      await t.page.getByText('prog1.py', { exact: true }).first().waitFor();
    }
    await typing;
    await t.pick(1); await t.toggle();
    await t.cursorTo('alpha1');
    await t.type(run(10, 'T'));
    await expectSame(kid, 1, [t, s], [run(150, 'S'), run(10, 'T')]);
  },
  async 'Wi-Fi drops while both type'({ kid, both }) {
    const [t, s] = await both();
    await t.cursorTo('alpha1'); await s.cursorTo('delta1');
    const typing = Promise.all([t.type(run(100, 'T'), 50), s.type(run(100, 'S'), 50)]);
    await sleep(1500); s.link.cut(); await sleep(1500); t.link.cut(); await sleep(1000);
    s.link.restore(); t.link.restore();
    await typing;
    await expectSame(kid, 1, [t, s], [run(100, 'T'), run(100, 'S')], 25_000);
  },
  async 'reload right after typing'({ kid, both }) {
    const [t, s] = await both();
    await s.cursorTo('alpha1'); await s.type(run(20, 'S'), 5); await s.page.reload();
    await s.page.locator('.view-line').first().waitFor();
    await t.cursorTo('echo1'); await t.type(run(20, 'T'), 5); await t.page.reload();
    await t.page.getByText('prog1.py', { exact: true }).first().waitFor();
    await t.pick(1);
    await expectSame(kid, 1, [t, s], [run(20, 'S'), run(20, 'T')]);
  },
  async 'reload while offline keeps the text'({ kid, both }) {
    const [t, s] = await both();
    await s.cursorTo('alpha1');
    s.link.cut();
    await s.type(run(20, 'S'), 5);
    await sleep(200);
    s.link.restore();
    await s.page.reload();
    await s.page.locator('.view-line').first().waitFor();
    await expectSame(kid, 1, [t, s], [run(20, 'S')]);
  },
  async 'undo takes back only your own typing'({ kid, both }) {
    const [t, s] = await both();
    await s.cursorTo('delta1'); await s.type('SSSwrong', 10); await sleep(800);
    await t.cursorTo('alpha1'); await t.type(run(12, 'T'), 10); await sleep(800);
    await s.page.keyboard.press('Control+Z'); await sleep(200); await s.page.keyboard.press('Control+Z');
    await expectSame(kid, 1, [t, s], [run(12, 'T')]);
    if ((await s.text()).includes('SSSwrong')) throw new Error('the student\'s own typing is still there');
  },
  async 'Run right after the teacher typed'({ kid, both }) {
    const [t, s] = await both();
    await t.page.locator('.view-line', { hasText: 'run1' }).first().click();
    await t.page.keyboard.press('Control+End');
    await t.type('print("tea"+"cher")', 10);
    await until(async () => (await s.text()).includes('cher'), 5000);
    await s.page.getByRole('button', { name: /^Ausführen$/ }).click();
    const ok = await until(() => s.page.evaluate(() => /teacher/.test([...document.querySelectorAll('.xterm-rows')].map((e) => e.innerText).join('\n'))), 8000);
    if (!ok) throw new Error('the program ran without the teacher\'s line');
  },
  async 'real programming: Enter, brackets, paste, delete'({ kid, both }) {
    const [t, s] = await both();
    await t.cursorTo('alpha1'); await s.cursorTo('delta1');
    await Promise.all([
      (async () => {
        await t.page.keyboard.press('Enter');
        await t.type('for i in range(3):', 15); await t.page.keyboard.press('Enter');
        await t.type('print("a", i)', 15); await t.page.keyboard.press('Enter');
        await t.page.keyboard.press('Backspace'); await t.type('ende = [1, 2]', 15);
      })(),
      (async () => {
        // Text copied on Windows has other line ends.
        await s.page.evaluate((text) => navigator.clipboard.writeText(text), '\r\nx = 1\r\ny = 2\r\n# 🐢 fertig');
        await s.page.keyboard.press('Control+V');
        await s.type(' ok', 30);
        for (let i = 0; i < 3; i++) await s.page.keyboard.press('Backspace');
        await s.type(' gut', 30);
      })(),
    ]);
    await expectSame(kid, 1, [t, s], ['# alpha1 \nfor i in range(3):\n    print("a", i)\nende = [1, 2]\n# bravo1', '# delta1 \nx = 1\ny = 2\n# 🐢 fertig gut\n# echo1']);
  },
  async 'teacher hops between two students'({ kid, both, person }) {
    const [t, s] = await both();
    const other = await newStudent();
    const o = await person(openStudent(other));
    await Promise.all([s.cursorTo('delta1'), o.cursorTo('delta1')]);
    const typing = Promise.all([s.type(run(120, 'S'), 40), o.type(run(120, 'O'), 40)]);
    const goTo = (id) => t.page.evaluate((path) => { history.pushState(null, '', path); }, `/admin/student/${id}`);
    for (let i = 0; i < 12; i++) { await goTo(i % 2 ? kid.id : other.id); await sleep(i % 3 ? 60 : 700); }
    await goTo(other.id);
    await until(async () => (await t.text()).includes('OOO'), 8000);
    await t.pick(1);
    if (await t.page.locator('#coedit-mode[data-state="unchecked"]').count()) await t.toggle();
    await t.cursorTo('alpha1'); await t.type(run(20, 'T'));
    await typing;
    await expectSame(other, 1, [t, o], [run(120, 'O'), run(20, 'T')]);
    await expectSame(kid, 1, [s], [run(120, 'S')]);
  },
  async 'AI suggestion while the teacher types'({ kid, both }) {
    const [t, s] = await both();
    await t.cursorTo('alpha1');
    const typing = t.type(run(60, 'T'), 40);
    await sleep(900);
    // Accepting replaces the whole file with what the AI saw plus its change.
    const now = await saved(kid, 1);
    await api('/ai/suggestion/accept', { student: kid.sid }, { fileId: kid.files[0].id, newContent: `${now}print("vorschlag")\n`, lineStart: null, lineEnd: null });
    await typing;
    await expectSame(kid, 1, [t, s], ['print("vorschlag")', 'TTT']);
  },
  async 'accepted AI suggestion: right file, keeps typing, Undo works'({ kid, both }) {
    const [t, s] = await both();
    // The browser believes the AI is on; its answer comes from here.
    const line = 'print("vorschlag")';
    await s.page.route('**/api/ai/student-config', (r) => r.fulfill({ json: { mode: 'agent' } }));
    await s.page.route('**/api/ai/chat', async (r) => {
      const { fileContext } = r.request().postDataJSON();
      await sleep(1000);
      const event = { type: 'suggestion', cleanText: 'Hier', suggestion: { file: 'prog1.py', newContent: fileContext + line + '\n', explanation: 'x' } };
      await r.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify(event)}\n\n` });
    });
    await s.page.evaluate((id) => { const d = new Date(); localStorage.setItem(`pylearn-ai-privacy-check:${id}`, `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`); }, kid.id);
    await s.page.reload();
    await s.page.locator('.view-line').first().waitFor();
    await s.page.getByPlaceholder('Stell eine Frage…').fill('Hilfe');
    await s.page.keyboard.press('Enter');
    await s.cursorTo('delta1'); await s.type(run(10, 'S'), 10);
    await t.cursorTo('alpha1');
    const typing = t.type(run(60, 'T'), 40);
    await s.pick(2);
    await s.page.getByRole('button', { name: 'Übernehmen' }).click();
    await typing;
    await expectSame(kid, 1, [t, s], [line, run(10, 'S'), run(60, 'T')]);
    if (await saved(kid, 2) !== program(2)) throw new Error('the suggestion went into the wrong file');
    await s.cursorTo('echo1'); await s.page.keyboard.press('Control+Z');
    await expectSame(kid, 1, [t, s], [run(10, 'S'), run(60, 'T')]);
    if ((await s.text()).includes(line)) throw new Error('Undo did not take the suggestion back');
  },
  async 'typing in another file survives a reload while offline'({ kid, both }) {
    const [t, s] = await both();
    await s.pick(3); await s.cursorTo('alpha3');
    s.link.cut();
    await s.type(run(20, 'S'), 5);
    await sleep(700);
    s.link.restore();
    await s.page.reload(); // shows program 1 again
    await s.page.locator('.view-line').first().waitFor();
    await t.pick(3);
    await expectSame(kid, 3, [t], [run(20, 'S')]);
  },
  async 'nothing stays on the laptop after logout'({ kid, both }) {
    const [, s] = await both();
    await s.cursorTo('alpha1');
    s.link.latency = 2500; // too slow to deliver before the logout
    await s.type(run(20, 'S'), 5);
    await sleep(700);
    const drafts = () => s.page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('pylearn-draft')).length);
    if (!await drafts()) throw new Error('the test is too fast, there was no draft');
    await s.page.locator('header button[title="Abmelden"]').click();
    await sleep(3500);
    s.link.latency = LATENCY;
    await s.page.waitForURL((u) => u.pathname === '/', { timeout: 20_000 });
    if (await drafts()) throw new Error('a draft was left behind');
  },
  async 'deleting a file the teacher has open'({ kid, both }) {
    const [t, s] = await both();
    await t.type('x', 5);
    await api(`/files/${kid.files[0].id}`, { student: kid.sid }, undefined, 'DELETE');
    await sleep(3000);
    await t.pick(2); await s.pick(2);
    await t.cursorTo('alpha2'); await t.type(run(10, 'T'));
    await expectSame(kid, 2, [t, s], [run(10, 'T')]);
  },
  async 'teacher view follows the student\'s file'({ kid, person }) {
    const s = await person(openStudent(kid));
    await s.pick(3);
    const t = await person(openTeacher(kid, { coEdit: false, file: 0 }));
    const shows = (p, n) => until(async () => (await p.text()).includes(`alpha${n}`), 6000);
    if (!await shows(t, 3)) throw new Error('did not open the file of the student');
    await s.pick(2);
    if (!await shows(t, 2)) throw new Error('did not follow');
    await t.pick(4); await s.pick(1); await sleep(1500);
    if (!await shows(t, 4)) throw new Error('jumped away although the teacher had picked a file');
  },
  async 'notice "teacher is watching" is right'({ both }) {
    const [t, s] = await both();
    const badge = s.page.locator('header .animate-pulse', { hasText: /Lehr/ });
    const is = (want) => until(async () => (await badge.count() > 0) === want, 6000);
    if (!await is(true)) throw new Error('missing while the teacher watches');
    await s.page.reload(); await s.page.locator('.view-line').first().waitFor();
    if (!await is(true)) throw new Error('missing after the student reloads');
    await t.page.goto('about:blank');
    if (!await is(false)) throw new Error('still there after the teacher closed the tab');
  },
};
// These stop the server for everyone, so they run alone.
const restarts = {
  async 'server restart while both type'({ kid, both }) {
    const [t, s] = await both();
    await t.cursorTo('alpha1'); await s.cursorTo('delta1');
    const typing = Promise.all([t.type(run(120, 'T'), 50), s.type(run(120, 'S'), 50)]);
    await sleep(2500); await stopServer('SIGTERM'); await startServer();
    await typing;
    await expectSame(kid, 1, [t, s], [run(120, 'T'), run(120, 'S')], 30_000);
  },
  async 'server crash while both type'({ kid, both }) {
    const [t, s] = await both();
    await t.cursorTo('alpha1'); await s.cursorTo('delta1');
    const typing = Promise.all([t.type(run(120, 'T'), 50), s.type(run(120, 'S'), 50)]);
    await sleep(2700); await stopServer('SIGKILL'); await startServer();
    await typing;
    await expectSame(kid, 1, [t, s], [run(120, 'T'), run(120, 'S')], 30_000);
  },
};

(async () => {
  await startServer();
  teacherSid = cookieOf(await fetch(`${BASE}/api/login`, { redirect: 'manual' }), 'sid');
  // Without this the daily privacy check covers the editor.
  await api('/admin/ai-config', { admin: teacherSid }, { mode: 'off' }, 'PUT');
  browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  let failed = 0;
  const runOne = async (name, fn) => {
    const people = [];
    let error = null;
    try {
      const kid = await newStudent();
      const both = async () => { people.push(...await Promise.all([openTeacher(kid), openStudent(kid)])); return people; };
      const person = async (p) => { people.push(await p); return people[people.length - 1]; };
      await fn({ kid, both, person });
      const crash = people.flatMap((p) => p.errors);
      if (crash.length) error = `page errors: ${crash.join('; ')}`;
    } catch (err) { error = err.message.split('\nCall log')[0]; }
    await Promise.all(people.map((p) => p.close().catch(() => {})));
    if (error) failed++;
    console.log(`${error ? 'FAIL' : 'PASS'} | ${name}${error ? `\n    ${error}` : ''}`);
  };
  const wanted = (set) => Object.entries(set).filter(([n]) => !ONLY.length || ONLY.some((o) => n.includes(o)));
  const queue = wanted(scenarios);
  const total = queue.length + wanted(restarts).length;
  await Promise.all(Array.from({ length: 4 }, async () => { for (let j; (j = queue.shift());) await runOne(...j); }));
  for (const j of wanted(restarts)) await runOne(...j);
  console.log(`${total - failed}/${total} passed`);
  await browser.close();
  await stopServer('SIGKILL');
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); server?.kill('SIGKILL'); process.exit(1); });
