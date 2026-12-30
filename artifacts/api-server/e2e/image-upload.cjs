// Picture upload test: a teacher shares pictures with everyone, and a student uploads good, huge, odd and broken pictures and uses them in an adventure.
// Usage: pnpm --filter @workspace/pylearn build && pnpm --filter @workspace/api-server build
//        DATABASE_URL=postgres://... node artifacts/api-server/e2e/image-upload.cjs [screenshot folder]
// Starts its own server on PORT (default 8096) with an empty upload folder. Needs Chrome (CHROME=path).
// Only ever use it with a local test database (it creates a student account).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright-core');
const sharp = require('sharp');

const PORT = Number(process.env.PORT || 8096);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.argv[2];
if (/fly|flycast|internal/.test(process.env.DATABASE_URL || 'fly')) { console.error('Set DATABASE_URL to a local test database.'); process.exit(1); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pylearn-image-e2e-'));
const file = (name, data) => { const p = path.join(tmp, name); fs.writeFileSync(p, data); return p; };
const cookieOf = (res, name) => res.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith(`${name}=`)).slice(name.length + 1);
const json = { 'content-type': 'application/json' };
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${detail}`}`); };

const PROGRAM = `from pylearn import scene, show_sprite, say
scene("grosser wald")
show_sprite("Süßer Drache (1)", x=60, y=150, size=200)
show_sprite("feuer.gif", x=300, y=150, size=150)
say("Da ist ein Drache!")
`;

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, '../dist/index.cjs')], {
    env: { ...process.env, PORT: String(PORT), LOCAL_AUTH: 'true', NODE_ENV: 'production', APP_URL: BASE, UPLOAD_DIR: path.join(tmp, 'store') },
    stdio: ['ignore', 'ignore', process.env.VERBOSE ? 'inherit' : 'ignore'],
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--no-sandbox'], env: { ...process.env, LC_ALL: 'C.UTF-8' } }); // file names with umlauts
  try {
    for (let i = 0; i < 150; i++) {
      if (await fetch(`${BASE}/api/healthz`).then((r) => r.ok, () => false)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const admin = cookieOf(await fetch(`${BASE}/api/login`, { redirect: 'manual' }), 'sid');
    const group = await fetch(`${BASE}/api/admin/student-groups`, { method: 'POST', headers: { ...json, cookie: `sid=${admin}`, 'x-session-type': 'admin' }, body: JSON.stringify({ name: `images-${Date.now()}`, count: 1, aiCredits: 0 }) });
    const kid = (await group.json()).students[0];
    const login = await fetch(`${BASE}/api/auth/student-login`, { method: 'POST', headers: json, body: JSON.stringify({ displayName: kid.displayName, pin: kid.pin }) });
    const sid = cookieOf(login, 'sid_student');
    await fetch(`${BASE}/api/files`, { method: 'POST', headers: { ...json, cookie: `sid_student=${sid}`, 'x-session-type': 'student' }, body: JSON.stringify({ filename: 'bilder.py', content: PROGRAM }) });

    // ── Pictures ──
    const photo = await sharp(crypto.randomBytes(12 * 8 * 3), { raw: { width: 12, height: 8, channels: 3 } }).resize(6000, 4000, { fit: 'fill', kernel: 'cubic' }).jpeg().toBuffer();
    const blob = (color) => `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><circle cx="200" cy="150" r="120" fill="${color}"/></svg>`;
    const dragon = await sharp(Buffer.from(blob('limegreen'))).png().toBuffer();
    const frames = await Promise.all(['red', 'orange', 'yellow'].map((c) => sharp(Buffer.from(blob(c))).png().toBuffer()));
    const fire = await sharp(frames, { join: { animated: true } }).gif({ delay: [150, 150, 150] }).toBuffer();

    const ctx = await browser.newContext({ viewport: { width: 1400, height: 800 }, locale: 'de-DE' });
    await ctx.addCookies([{ name: 'sid_student', value: sid, url: BASE }]);
    ctx.setDefaultTimeout(15_000);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => { if (e.message !== 'Canceled') errors.push(e.message); });
    // Without this the daily privacy check covers the page.
    await page.addInitScript((id) => { const d = new Date(); localStorage.setItem(`pylearn-ai-privacy-check:${id}`, `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`); }, kid.id);
    await page.goto(`${BASE}/workspace`);
    await page.getByText('bilder.py', { exact: true }).first().click();
    // The page connects a second time once it knows that this is a student; Run needs that connection.
    await page.waitForTimeout(2500);

    const input = page.locator('input[type=file][accept^="image"]');
    const upload = async (p) => {
      const answer = page.waitForResponse((r) => r.url().endsWith('/api/adventure/images') && r.request().method() === 'POST');
      await input.setInputFiles(p);
      return (await answer).status();
    };
    const run = () => page.getByRole('button', { name: /^Ausführen$/ }).click();
    const sprite = (name) => page.locator(`img[alt="${name}"]`);
    const loaded = (name) => sprite(name).evaluate((el) => el.decode().then(() => el.naturalWidth, () => 0));

    check('huge photo is accepted', (await upload(file('großer Wald.jpeg', photo))) === 200);
    check('GIF is accepted', (await upload(file('Feuer.gif', fire))) === 200);
    await page.getByText('grosser_Wald', { exact: true }).waitFor();

    // The dragon is still missing: its name shows instead, and appears after the upload without a reload.
    await run();
    await page.getByText('Süßer Drache (1)', { exact: true }).last().waitFor();
    check('background picture is shown', await page.locator('[style*="grosser_Wald.webp"]').count() === 1);
    check('animation is shown', (await loaded('feuer.gif')) === 400);
    check('PNG with umlauts is accepted', (await upload(file('Süßer Drache (1).png', dragon))) === 200);
    await sprite('Süßer Drache (1)').waitFor();
    check('new picture appears in the open scene', (await loaded('Süßer Drache (1)')) === 400);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'adventure.png') });

    const small = { x: 60, y: 60, width: 1, height: 1 };
    const shot = async () => (await page.screenshot({ clip: { ...small, ...(await sprite('feuer.gif').boundingBox()) } })).toString('base64');
    const seen = new Set();
    for (let i = 0; i < 12; i++) { seen.add(await shot()); await page.waitForTimeout(70); }
    check('animation moves', seen.size > 1);

    const before = await sprite('Süßer Drache (1)').getAttribute('src');
    await upload(file('Süßer Drache (1).jpg', await sharp(Buffer.from(blob('blue'))).flatten({ background: 'white' }).resize(200).jpeg().toBuffer()));
    await page.waitForFunction((src) => document.querySelector('img[alt="Süßer Drache (1)"]')?.getAttribute('src') !== src, before);
    check('replaced picture is shown at once', (await loaded('Süßer Drache (1)')) === 200);

    // ── Not usable ──
    const message = async (name, p, text, sent = true) => {
      if (sent) check(`${name} is refused`, (await upload(p)) === 400); else await input.setInputFiles(p);
      const ok = await page.getByText(text).first().waitFor().then(() => true, () => false);
      check(`${name}: the reason is shown`, ok);
    };
    await message('web page saved as picture', file('drache.png', '<!DOCTYPE html><html></html>'), /kein Bild|not a picture/);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'fehler.png') });
    await message('half a download', file('halb.jpg', photo.subarray(0, photo.length / 3)), /kaputt|damaged/);
    await message('SVG', file('logo.svg', blob('red')), /Bildformat|picture format/);
    await message('26 MB file', file('film.gif', Buffer.alloc(26 * 1024 * 1024)), /25 MB/, false);

    // ── Pictures for everyone ──
    const asKid = { cookie: `sid_student=${sid}`, 'x-session-type': 'student' };
    const tctx = await browser.newContext({ viewport: { width: 1400, height: 800 }, locale: 'de-DE' });
    await tctx.addCookies([{ name: 'sid', value: admin, url: BASE }]);
    tctx.setDefaultTimeout(15_000);
    tctx.on('page', (p) => p.on('dialog', (d) => d.accept()));
    const teacher = await tctx.newPage();
    teacher.on('pageerror', (e) => { if (e.message !== 'Canceled') errors.push(`teacher: ${e.message}`); });
    await teacher.addInitScript(() => { const d = new Date(); localStorage.setItem('pylearn-ai-privacy-check:teacher-demo', `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`); });
    await teacher.goto(`${BASE}/admin/demo-workspace`);
    const forAll = teacher.locator('[data-images=shared]');
    const shareAll = (files) => forAll.locator('input[type=file]').setInputFiles(files);
    const kidList = page.locator('[data-images=shared]');
    check('student sees no empty list for everyone', (await kidList.count()) === 0);

    const png = (color) => sharp(Buffer.from(blob(color))).resize(300).png().toBuffer();
    await shareAll([file('Tür.png', await png('brown')), file('Süßer Drache (1).png', await png('purple')), file('geist.png', await png('white')), file('kaputt.png', 'nothing')]);
    await teacher.getByText(/kaputt\.png: .*kein Bild/).first().waitFor();
    check('teacher uploads several at once, the bad one is named', (await forAll.locator('span[title]').count()) === 3);
    await kidList.getByText('Tuer', { exact: true }).waitFor();
    check('student sees them without a reload, and has no buttons there', (await kidList.locator('span[title]').count()) === 3 && (await kidList.locator('button, input').count()) === 0);
    if (SHOTS) { await teacher.screenshot({ path: path.join(SHOTS, 'lehrer.png') }); }

    await fetch(`${BASE}/api/files`, { method: 'POST', headers: { ...json, ...asKid }, body: JSON.stringify({ filename: 'alle.py', content: 'from pylearn import scene, show_sprite\nscene("Tür")\nshow_sprite("geist", x=50, y=50, size=150)\nshow_sprite("Süßer Drache (1)", x=300, y=50, size=150)\n' }) });
    await page.reload();
    await page.getByText('alle.py', { exact: true }).first().click();
    await page.waitForTimeout(2500);
    await run();
    await sprite('geist').waitFor();
    check('program uses a shared picture', (await loaded('geist')) === 300 && (await page.locator('[style*="shared-images/Tuer.webp"]').count()) === 1);
    check('own picture with the same name wins', (await sprite('Süßer Drache (1)').getAttribute('src')).includes(`/uploads/${kid.id}/`));
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'schueler.png') });

    const form = new FormData();
    form.append('image', new Blob([dragon]), 'x.png');
    const kidPost = await fetch(`${BASE}/api/adventure/shared-images`, { method: 'POST', headers: asKid, body: form });
    const kidDelete = await fetch(`${BASE}/api/adventure/shared-images/geist.webp`, { method: 'DELETE', headers: asKid });
    const stranger = await fetch(`${BASE}/api/adventure/shared-images/geist.webp`);
    check('students cannot change them, strangers cannot see them', kidPost.status === 403 && kidDelete.status === 403 && stranger.status === 401, `${kidPost.status} ${kidDelete.status} ${stranger.status}`);
    const escape = await fetch(`${BASE}/api/adventure/shared-images/${encodeURIComponent(`../${kid.id}/Feuer.webp`)}`, { headers: asKid });
    check('names cannot leave the shared folder', escape.status === 404, String(escape.status));

    await forAll.getByText('geist', { exact: true }).hover();
    await forAll.getByRole('button', { name: /geist/ }).click();
    await kidList.getByText('geist', { exact: true }).waitFor({ state: 'detached' });
    check('teacher deletes one, it disappears for the student', (await kidList.locator('span[title]').count()) === 2);

    const list = await (await fetch(`${BASE}/api/adventure/images`, { headers: { cookie: `sid_student=${sid}`, 'x-session-type': 'student' } })).json();
    check('only usable pictures are stored, all small', list.filter((i) => !i.shared).length === 3 && list.every((i) => i.size < 3 * 1024 * 1024), JSON.stringify(list));
    check('no errors in the browser', errors.length === 0, errors.join(' | '));

    const del = await fetch(`${BASE}/api/admin/students/${kid.id}`, { method: 'DELETE', headers: { cookie: `sid=${admin}`, 'x-session-type': 'admin' } });
    check('deleting the student deletes the pictures', del.ok && !fs.existsSync(path.join(tmp, 'store', kid.id)) && fs.existsSync(path.join(tmp, 'store', '_shared', 'Tuer.webp')));
  } finally {
    await browser.close();
    server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
main().catch((e) => { failed++; console.error('FAIL ', e.message); }).finally(() => { console.log(failed ? `${failed} failed` : 'all passed'); process.exit(failed ? 1 : 0); });
