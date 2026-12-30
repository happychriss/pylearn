import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { DocSession, applyEdits, merge3, textEdits, type Draft, type ServerDocMessage } from "@workspace/collab";
import { CollabHub, type DocClient, type DocStore, type SyncState } from "./collab-hub";

// ── Comparing and merging texts ──────────────────────────────────────────────

test("textEdits turns one text into the other and leaves the rest alone", () => {
  const a = "a = 1\nb = 2\nc = 3\n";
  assert.deepEqual(textEdits(a, "a = 1\nb = 25\nc = 3\n"), [{ from: 11, to: 11, insert: "5" }]);
  for (const b of ["", "x", "c = 3\n", "a = 1\nc = 3\nb = 2\n", `${a}🐢`, "a = 9\nb = 2\nc = 4"]) {
    assert.equal(applyEdits(a, textEdits(a, b)), b);
    assert.equal(applyEdits(b, textEdits(b, a)), a);
  }
});

test("textEdits never cuts an emoji in half", () => {
  const [edit] = textEdits("x🐢y", "x🐶y");
  assert.deepEqual(edit, { from: 1, to: 3, insert: "🐶" });
});

test("merge3 keeps both sides", () => {
  const base = "eins\nzwei\ndrei\n";
  assert.equal(merge3(base, "eins!\nzwei\ndrei\n", "eins\nzwei\ndrei?\n"), "eins!\nzwei\ndrei?\n");
  assert.equal(merge3(base, "eins\nzwei\ndrei\nneu\n", "zwei\ndrei\n"), "zwei\ndrei\nneu\n");
  assert.equal(merge3(base, base, "x"), "x");
  assert.equal(merge3(base, "x", base), "x");
});

test("merge3 does not double what both sides already have", () => {
  // The server saved a part of the line before it restarted, the browser has more of it.
  assert.equal(merge3("# a \nb\n", "# a hallo\nb\n", "# a hal\nb\n", true), "# a hallo\nb\n");
  assert.equal(merge3("# a \nb\n", "# a halloX\nb\n", "# a halloY\nb\n", true), "# a halloXY\nb\n");
  assert.equal(merge3("a\n", "a\nneu\n", "a\nneu\n"), "a\nneu\n");
});

test("merge3 keeps equal characters that were typed by two people", () => {
  assert.equal(merge3("# a \n", "# a x0\n", "# a y0\n"), "# a x0y0\n");
});

// ── A class of browsers on a bad network ─────────────────────────────────────

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

class World {
  db = new Map<number, { userId: string; content: string; sync?: SyncState }>();
  failSaves = false;
  name = "";
  hub: CollabHub;
  people: Person[] = [];
  constructor(public random: () => number, content: string) {
    this.db.set(1, { userId: "kid", content });
    this.hub = this.newHub();
  }
  private newHub() {
    const store: DocStore = {
      load: async (id) => { const f = this.db.get(id); return f ? { ...f } : null; },
      save: async (id, text, sync) => {
        if (this.failSaves) throw new Error("database is down");
        const f = this.db.get(id);
        if (f) Object.assign(f, { content: text, sync });
        return !!f;
      },
      saveSync: async (id, sync) => { this.db.get(id)!.sync = sync; },
    };
    return new CollabHub(store);
  }
  async pass(ms: number) {
    for (let t = 0; t < ms; t += 10) { mock.timers.tick(10); await settle(); }
  }
  /** Stop the server like a deploy (saves first) or like a crash, then start a new one. */
  async restart(crash: boolean) {
    const old = this.hub;
    this.people.forEach((p) => p.disconnect());
    if (!crash) await old.flush();
    // A dead process saves nothing any more.
    (old as unknown as { save: () => Promise<void> }).save = async () => {};
    this.hub = this.newHub();
  }
}

class Person {
  editor: string;
  session: DocSession;
  private link: { client: DocClient; up: boolean; busyUntil: [number, number] } | null = null;
  private reloads = 0;
  constructor(private world: World, readonly userId = "kid", readonly role = "student", draft: Draft | null = null) {
    this.session = this.start(draft);
    this.editor = this.session.text;
    world.people.push(this);
  }
  private start(draft: Draft | null): DocSession {
    const { world } = this;
    return new DocSession({
      fileId: 1, content: world.db.get(1)!.content, draft,
      send: (msg) => {
        const link = this.link;
        if (!link?.up) return false;
        this.deliver(link, 0, () => {
          const { hub } = world;
          const m = { ...msg };
          if (m.type === "doc-open") void hub.open(link.client, m);
          else if (m.type === "doc-update") hub.update(link.client, m);
          else if (m.type === "doc-close") hub.close(link.client, m);
          else void hub.saveNow(link.client, m);
        });
        return true;
      },
      onEdits: (edits) => { this.editor = applyEdits(this.editor, edits); },
    });
  }
  /** Close the page and open it again. The file list shows what the database has. */
  reload() {
    const { draft } = this.session;
    this.disconnect();
    this.session.close();
    this.session = this.start(draft);
    this.editor = this.session.text;
    this.reloads++;
    this.connect();
  }
  /** Messages keep their order but arrive after a random delay, or never if the line is cut. */
  private deliver(link: NonNullable<Person["link"]>, way: 0 | 1, fn: () => void) {
    const at = Math.max(link.busyUntil[way], Date.now() + this.world.random() * 200);
    link.busyUntil[way] = at;
    setTimeout(() => { if (link.up) fn(); }, at - Date.now());
  }
  connect() {
    this.disconnect();
    const link: NonNullable<Person["link"]> = {
      up: true, busyUntil: [0, 0],
      client: { userId: this.userId, role: this.role, send: (msg: ServerDocMessage) => this.deliver(link, 1, () => this.session.receive(msg)) },
    };
    this.link = link;
    this.session.open();
  }
  disconnect() {
    if (!this.link?.up) return;
    this.link.up = false;
    this.world.hub.drop(this.link.client);
    this.session.disconnected();
  }
  /** Type like a human: one character at a time, the cursor moves along with foreign edits. */
  async type(word: string, afterLine: string) {
    let at = this.editor.indexOf(afterLine) + afterLine.length;
    let typed = "";
    for (const ch of word) {
      this.editor = this.editor.slice(0, at) + ch + this.editor.slice(at);
      this.session.edit([{ from: at, to: at, insert: ch }]);
      typed += ch;
      const { reloads } = this;
      const mark = this.session.mark(at + 1);
      await this.world.pass(10 + Math.floor(this.world.random() * 4) * 10);
      if (reloads === this.reloads) { at = mark(); continue; }
      // After a reload the fresh page needs a moment to show everything that was typed.
      await this.world.pass(1_500);
      for (let i = 0; !this.editor.includes(typed); i++) {
        if (i > 20) throw new Error(`${this.world.name}: "${typed}" is gone after a reload:\n${this.editor}`);
        await this.world.pass(500);
      }
      at = this.editor.indexOf(typed) + typed.length;
    }
  }
}

function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const START = "# alpha \n# bravo \n# charlie \n";
const quiet = () => { mock.method(console, "error", () => {}); };
async function inWorld(seed: number, fn: (w: World) => Promise<void>) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  try { await fn(new World(seeded(seed), START)); } finally { mock.timers.reset(); mock.restoreAll(); }
}
async function assertSame(w: World, words: string[], where: string) {
  await w.pass(12_000);
  const db = w.db.get(1)!.content;
  for (const p of w.people) {
    assert.equal(p.editor, db, `${where}: editor differs from the database`);
    assert.equal(p.session.text, db, where);
    assert.ok(p.session.isSaved, `${where}: not marked as saved`);
    assert.equal(p.session.draft, null, `${where}: a draft was left behind`);
  }
  for (const word of words) assert.equal(db.split(word).length - 1, 1, `${where}: "${word}" lost or doubled in\n${db}`);
}

test("only the owner and a teacher can open a file", async () => {
  await inWorld(1, async (w) => {
    const other = new Person(w, "neighbour");
    other.connect();
    await other.type("hack", "# alpha ");
    await w.pass(5_000);
    assert.equal(w.db.get(1)!.content, START);
    const teacher = new Person(w, "t", "admin");
    teacher.connect();
    await w.pass(1_000);
    assert.ok(teacher.session.isSynced);
  });
});

test("typing before the server has answered is kept", async () => {
  await inWorld(2, async (w) => {
    const kid = new Person(w);
    kid.connect();
    await kid.type("schnell", "# alpha ");
    await assertSame(w, ["schnell"], "early typing");
  });
});

test("a draft from a closed page is added once", async () => {
  await inWorld(3, async (w) => {
    w.db.get(1)!.content = START.replace("bravo", "BRAVO");
    const kid = new Person(w, "kid", "student", { epoch: null, state: "", base: START, text: START.replace("# alpha ", "# alpha offline") });
    kid.connect();
    await assertSame(w, ["offline", "BRAVO"], "draft");
  });
});

test("undo takes back only the own typing", async () => {
  await inWorld(4, async (w) => {
    const [kid, teacher] = [new Person(w), new Person(w, "t", "admin")];
    kid.connect(); teacher.connect();
    await w.pass(500);
    await kid.type("falsch", "# alpha ");
    await teacher.type("richtig", "# bravo ");
    await w.pass(500);
    kid.session.undo();
    await assertSame(w, ["richtig"], "undo");
    assert.ok(!w.db.get(1)!.content.includes("falsch"));
  });
});

test("a server-side change (AI suggestion, reset) reaches everyone and keeps other typing", async () => {
  await inWorld(5, async (w) => {
    const kid = new Person(w);
    kid.connect();
    await w.pass(500);
    await w.hub.write(1, START + "print(1)\n");
    await kid.type("mehr", "# bravo ");
    await assertSame(w, ["print(1)", "mehr"], "write");
    w.hub.remove(1);
    assert.equal(w.hub.liveText(1), undefined);
  });
});

test("while the database is down nothing is lost, and it is saved later", async () => {
  quiet();
  await inWorld(6, async (w) => {
    quiet();
    const kid = new Person(w);
    kid.connect();
    await w.pass(500);
    w.failSaves = true;
    await kid.type("wichtig", "# alpha ");
    await w.pass(20_000);
    assert.equal(w.db.get(1)!.content, START);
    assert.ok(!kid.session.isSaved);
    w.failSaves = false;
    await w.pass(15_000);
    await assertSame(w, ["wichtig"], "database down");
  });
});

test("text changed directly in the database is taken over once, also after a crash", async () => {
  await inWorld(7, async (w) => {
    const kid = new Person(w);
    kid.connect();
    await w.pass(500);
    w.db.get(1)!.content += "# library\n";
    await w.hub.refresh("kid");
    await w.pass(300);
    await w.restart(true);
    kid.connect();
    await kid.type("mehr", "# bravo ");
    await assertSame(w, ["# library", "mehr"], "refresh, then crash");
    // The same while the server is off.
    await w.restart(true);
    w.db.get(1)!.content += "# offline\n";
    kid.connect();
    await w.pass(1_000);
    await w.restart(true);
    kid.connect();
    await assertSame(w, ["# library", "# offline"], "changed while off");
  });
});

test("taking over a change from the database never undoes typing that is being saved", async () => {
  await inWorld(8, async (w) => {
    const kid = new Person(w);
    kid.connect();
    await w.pass(500);
    const { store } = w.hub as unknown as { store: DocStore };
    const load = store.load;
    // The database answers slowly, with the text from before the save.
    store.load = async (id) => { const row = await load(id); await new Promise((r) => setTimeout(r, 3_000)); store.load = load; return row; };
    const refresh = w.hub.refresh("kid");
    await kid.type("neu", "# alpha ");
    await w.pass(5_000);
    await refresh;
    await assertSame(w, ["neu"], "refresh during a save");
  });
});

test("one browser with a gap does not disturb the others", async () => {
  await inWorld(9, async (w) => {
    const [kid, broken] = [new Person(w), new Person(w, "t", "admin")];
    kid.connect(); broken.connect();
    await w.pass(1_000);
    // The first of two edits never arrives.
    const update = w.hub.update.bind(w.hub);
    let lost = 0;
    w.hub.update = (client, msg) => { if (client.role === "admin" && !lost++) return; update(client, msg); };
    await broken.type("ab", "# bravo ");
    await broken.type("cd", "# bravo ab");
    const errors = mock.method(kid.session, "receive");
    await kid.type("weiter", "# alpha ");
    await assertSame(w, ["abcd", "weiter"], "gap");
    assert.ok(lost > 1);
    assert.ok(!errors.mock.calls.some((c) => (c.arguments[0] as ServerDocMessage).type === "doc-error"));
  });
});

test("an edit that is too big is taken back instead of being sent forever", async () => {
  mock.method(console, "warn", () => {});
  await inWorld(10, async (w) => {
    mock.method(console, "warn", () => {});
    const [kid, teacher] = [new Person(w), new Person(w, "t", "admin")];
    kid.connect(); teacher.connect();
    await w.pass(1_000);
    await kid.type("vorher", "# alpha ");
    await w.pass(1_000);
    for (const [size, name] of [[1_100_000, "refused by the server"], [1_600_000, "refused by the browser"]] as const) {
      const at = kid.editor.length;
      kid.editor += "x".repeat(size);
      kid.session.edit([{ from: at, to: at, insert: "x".repeat(size) }]);
      await w.pass(3_000);
      assert.equal(kid.editor.length, at, name);
    }
    await kid.type("nachher", "# bravo ");
    await assertSame(w, ["vorher", "nachher"], "too big");
  });
});

test("an accepted AI suggestion is one step that undo takes back", async () => {
  await inWorld(11, async (w) => {
    const [kid, teacher] = [new Person(w), new Person(w, "t", "admin")];
    kid.connect(); teacher.connect();
    await w.pass(500);
    await kid.type("davor", "# alpha ");
    const asked = kid.session.text;
    await teacher.type("lehrer", "# charlie ");
    kid.session.replace(merge3(asked, kid.session.text, asked + "print(1)\n"));
    await kid.type("danach", "# bravo ");
    await assertSame(w, ["davor", "lehrer", "danach", "print(1)"], "accepted");
    kid.session.undo();
    kid.session.undo();
    await assertSame(w, ["davor", "lehrer"], "undone");
    assert.ok(!w.db.get(1)!.content.includes("print(1)"));
  });
});

// Random typing with random connection losses, reloads, restarts and crashes.
// More seeds: PYLEARN_FUZZ=1000 pnpm --filter @workspace/api-server test
const SEEDS = Number(process.env.PYLEARN_FUZZ ?? 40);
for (const crash of [false, true]) {
  test(`random co-editing on a bad network ends in the same text everywhere (${crash ? "crashes" : "restarts"}, ${SEEDS} runs)`, async () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      await inWorld(seed, async (w) => {
        w.name = `seed ${seed}`;
        const people = [new Person(w), new Person(w, "t", "admin"), new Person(w)];
        people.forEach((p) => p.connect());
        const words: string[] = [];
        const lines = ["# alpha ", "# bravo ", "# charlie "];
        const typing = people.map(async (p, i) => {
          for (let k = 0; k < 4; k++) {
            // The first character is unique, so a word can be found again after a reload.
            const word = `${String.fromCharCode(0x4e00 + words.length)}${"xyz"[i].repeat(3 + Math.floor(w.random() * 8))}${k}`;
            words.push(word);
            await p.type(word, lines[Math.floor(w.random() * 3)]);
          }
        });
        let done = false;
        const all = Promise.all(typing).finally(() => { done = true; });
        all.catch(() => {}); // reported below
        while (!done) {
          const p = people[Math.floor(w.random() * 3)];
          const dice = w.random();
          if (dice < 0.25) { p.disconnect(); await w.pass(w.random() * 800); p.connect(); }
          else if (dice < 0.32) p.reload();
          else if (dice < 0.4) { await w.restart(crash); await w.pass(w.random() * 500); people.forEach((x) => x.connect()); }
          else await w.pass(300);
        }
        await all;
        await assertSame(w, words, `seed ${seed}`);
      });
    }
  });
}
