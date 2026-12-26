import { spawn } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { importObjects, writeText } from "@mirro/board";
import { startApi, testSecret, testUrl, type TestApi } from "./helpers.ts";
import { boardInDatabase, change, connected, createUser, note, savedRows, setupBoard, type Tab } from "./live-helpers.ts";

let api: TestApi;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());

/** A port that nothing else uses. */
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

describe("saved means saved", () => {
  it("confirms an edit, and shows it to others, only after the transaction has committed", async () => {
    const t = await setupBoard(api);
    const [asha, vik] = await Promise.all([connected(api, t.boardId, t.editor), connected(api, t.boardId, t.viewer)]);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const blocker = api.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Board" WHERE id = ${t.boardId} FOR UPDATE`;
      locked();
      await held;
    });
    await isLocked;
    asha.edit({ n: note("n") });
    await new Promise((done) => setTimeout(done, 300));
    expect([asha.saved, vik.objects, await savedRows(api, t.boardId)]).toEqual([0, {}, 0]);
    release();
    await blocker;
    await asha.allSaved();
    await vik.shows({ n: note("n") });
  });

  it("stores an update once, however often it is sent", async () => {
    const t = await setupBoard(api);
    const [asha, olga] = await Promise.all([connected(api, t.boardId, t.editor), connected(api, t.boardId, t.owner)]);
    const update = change(asha, (doc) => importObjects(doc, [note("n", { text: "once" })]));
    for (let i = 0; i < 3; i++) asha.send(update);
    olga.send(update);
    await Promise.all([asha.allSaved(), olga.allSaved()]);
    expect(await savedRows(api, t.boardId)).toBe(1);
    expect(await boardInDatabase(api, t.boardId)).toEqual({ n: note("n", { text: "once" }) });
  });

  it.each([
    ["before", 0],
    ["after", 1],
  ])("recovers when the database fails just %s the commit", async (when, rowsAfterFailure) => {
    const t = await setupBoard(api);
    const [asha, vik] = await Promise.all([connected(api, t.boardId, t.editor), connected(api, t.boardId, t.viewer)]);
    const real = api.db.$transaction.bind(api.db) as (...args: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(api.db, "$transaction").mockImplementationOnce((async (...args: unknown[]) => {
      if (when === "after") await real(...args);
      throw new Error("Connection to the database lost");
    }) as never);
    const update = change(asha, (doc) => importObjects(doc, [note("n")]));
    Y.applyUpdate(asha.doc, update);
    await Promise.all([asha.isClosed(1013), vik.isClosed(1013)]);
    spy.mockRestore();
    expect(asha.saved).toBe(0);
    expect(await savedRows(api, t.boardId)).toBe(rowsAfterFailure);

    await Promise.all([asha.connect(api), vik.connect(api)]);
    // Force the retry, even if the server already has it.
    asha.send(update);
    await asha.allSaved();
    await vik.shows({ n: note("n") });
    expect(await savedRows(api, t.boardId)).toBe(1);
  });
});

describe("restarts and lost connections", () => {
  it("finds everything again after a server restart", async () => {
    const first = await startApi();
    const t = await setupBoard(first);
    const [asha, olga] = await Promise.all([connected(first, t.boardId, t.editor), connected(first, t.boardId, t.owner)]);
    asha.edit({ a: note("a"), gone: note("gone") });
    asha.type("a", "hello");
    await olga.shows(asha.objects);
    olga.edit({ gone: null, a: { color: "green" } });
    await Promise.all([asha.allSaved(), olga.allSaved()]);
    await first.stop();
    await asha.isClosed(1012);

    const second = await startApi();
    try {
      const vik = await connected(second, t.boardId, t.viewer);
      await vik.shows({ a: note("a", { text: "hello", color: "green" }) });
      // Someone who worked on while the server was away.
      asha.type("a", "hello again");
      await asha.connect(second);
      await vik.shows({ a: note("a", { text: "hello again", color: "green" }) });
    } finally {
      await second.stop();
    }
  });

  it("a shutdown in the middle of work saves what it confirms, and nothing is lost", async () => {
    const first = await startApi();
    const t = await setupBoard(first);
    const tabs = await Promise.all([t.owner, t.editor].map((user) => connected(first, t.boardId, user)));
    for (let i = 0; i < 100; i++) tabs.forEach((tab, who) => tab.edit({ [`${who}-${i}`]: note(`${who}-${i}`) }));
    await expect.poll(() => tabs[0]!.saved).toBeGreaterThan(0);
    await first.stop();
    await Promise.all(tabs.map((tab) => tab.isClosed(1012)));
    expect(await savedRows(api, t.boardId)).toBeGreaterThanOrEqual(tabs[0]!.saved + tabs[1]!.saved);

    await Promise.all(tabs.map((tab) => tab.connect(api)));
    await Promise.all(tabs.map((tab) => tab.allSaved()));
    expect(Object.keys(await boardInDatabase(api, t.boardId))).toHaveLength(200);
  });

  it("keeps what it confirmed when the server process is killed", { timeout: 60_000 }, async () => {
    const t = await setupBoard(api);
    const port = await freePort();
    const server = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, DATABASE_URL: testUrl, JWT_SECRET: testSecret, PORT: String(port) },
      stdio: "ignore",
    });
    try {
      const url = `http://localhost:${port}`;
      await expect.poll(() => fetch(`${url}/api/health`).then((res) => res.status, () => 0), { timeout: 45_000 }).toBe(200);
      const asha = await connected({ url }, t.boardId, t.editor);
      asha.edit({ n: note("n") });
      asha.type("n", "confirmed");
      await asha.allSaved();
    } finally {
      server.kill("SIGKILL");
    }
    const vik = await connected(api, t.boardId, t.viewer);
    await vik.shows({ n: note("n", { text: "confirmed" }) });
  });

  it("exchanges what both sides missed after a lost connection", async () => {
    const t = await setupBoard(api);
    const [asha, olga] = await Promise.all([connected(api, t.boardId, t.editor), connected(api, t.boardId, t.owner)]);
    asha.edit({ n: note("n", { text: "plan" }) });
    await olga.shows({ n: note("n", { text: "plan" }) });
    await asha.disconnect();
    asha.type("n", "my plan");
    asha.edit({ offline: note("offline") });
    olga.type("n", "plan B");
    olga.edit({ n: { color: "blue" } });
    await olga.allSaved();
    await asha.connect(api);
    const both = { n: note("n", { text: "my plan B", color: "blue" }), offline: note("offline") };
    await Promise.all([asha.shows(both), olga.shows(both)]);
    await asha.allSaved();
    expect(await boardInDatabase(api, t.boardId)).toEqual(both);
  });
});

describe("many people at once", () => {
  it("keeps every edit when six people work on the same notes at the same time", async () => {
    const t = await setupBoard(api);
    const users = [t.owner, t.editor, t.commenter, t.viewer, t.outsider, t.editor];
    await Promise.all([t.commenter, t.viewer, t.outsider].map((user) => t.setRole(user, "EDITOR")));
    const tabs = await Promise.all(users.map((user) => connected(api, t.boardId, user)));
    tabs[0]!.edit({ shared: note("shared") });
    await Promise.all(tabs.map((tab) => tab.shows({ shared: note("shared") })));

    await Promise.all(
      tabs.map(async (tab, who) => {
        for (let i = 0; i < 20; i++) {
          tab.type("shared", `${tab.text("shared")}<${who}:${i}>`);
          tab.edit({ [`${who}-${i}`]: note(`${who}-${i}`, { x: i }) });
          if (i % 5 === 0) await new Promise((done) => setTimeout(done, 2));
        }
      }),
    );
    await Promise.all(tabs.map((tab) => tab.allSaved()));
    const stored = await boardInDatabase(api, t.boardId);
    await Promise.all(tabs.map((tab) => tab.shows(stored)));
    expect(Object.keys(stored)).toHaveLength(121);
    for (const who of tabs.keys()) for (let i = 0; i < 20; i++) expect(stored.shared!.text).toContain(`<${who}:${i}>`);
  });
});

describe("updates that would damage the board", () => {
  async function start() {
    const t = await setupBoard(api);
    const [asha, olga] = await Promise.all([connected(api, t.boardId, t.editor), connected(api, t.boardId, t.owner)]);
    olga.edit({ n: note("n", { text: "shared work" }) });
    await asha.shows(olga.objects);
    await olga.allSaved();
    return { ...t, asha, olga, before: olga.objects, rows: await savedRows(api, t.boardId) };
  }
  const objectsIn = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>("objects");

  it.each<[string, number, (tab: Tab) => Uint8Array]>([
    ["is not a Yjs update", 4400, () => new Uint8Array([1, 2, 3, 250, 251])],
    ["is empty", 4400, () => new Uint8Array()],
    ["erases an object", 4409, (tab) => change(tab, (doc) => objectsIn(doc).delete("n"))],
    ["replaces an object, as a careless import would", 4409, (tab) => change(tab, (doc) => objectsIn(doc).set("n", new Y.Map()))],
    ["changes what kind of object it is", 4409, (tab) => change(tab, (doc) => objectsIn(doc).get("n")!.set("type", "rect"))],
    ["puts text where a number belongs", 4422, (tab) => change(tab, (doc) => objectsIn(doc).get("n")!.set("x", "left"))],
    ["moves a note infinitely far away", 4422, (tab) => change(tab, (doc) => objectsIn(doc).get("n")!.set("x", Infinity))],
    ["moves a note absurdly far away", 4422, (tab) => change(tab, (doc) => objectsIn(doc).get("n")!.set("y", 1e12))],
    ["uses a colour that doesn't exist", 4422, (tab) => change(tab, (doc) => objectsIn(doc).get("n")!.set("color", "url(evil)"))],
    ["takes away a note's width", 4422, (tab) => change(tab, (doc) => objectsIn(doc).get("n")!.delete("w"))],
    ["makes a note's text enormous", 4422, (tab) => change(tab, (doc) => writeText(doc, "n", "", "x".repeat(60_000)))],
    ["adds an object without a type", 4422, (tab) => change(tab, (doc) => objectsIn(doc).set("m", new Y.Map([["x", 1]])))],
    ["adds something that is no object", 4422, (tab) => change(tab, (doc) => (objectsIn(doc) as Y.Map<unknown>).set("m", "text"))],
    ["counts edits to nothing", 4422, (tab) => change(tab, (doc) => doc.getMap("edits").set("m", new Y.Map()))],
    ["stores something outside the board", 4422, (tab) => change(tab, (doc) => doc.getMap("junk").set("a", 1))],
    ["replaces a note's text", 4409, (tab) => change(tab, (doc) => objectsIn(doc).get("n")!.set("text", new Y.Text("mine")))],
    ["resets the edit counts", 4409, (tab) => change(tab, (doc) => doc.getMap("edits").delete("n"))],
    [
      "builds on something the server never got",
      4409,
      (tab) => {
        const doc = new Y.Doc();
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(tab.doc));
        importObjects(doc, [note("lost")]);
        const before = Y.encodeStateVector(doc);
        importObjects(doc, [note("next")]);
        return Y.encodeStateAsUpdate(doc, before);
      },
    ],
  ])("refuses one that %s, without disturbing others", async (_what, code, make) => {
    const { asha, olga, before, rows, boardId } = await start();
    // Olga's edit arrives at the same moment and must get through.
    asha.send(make(asha));
    olga.edit({ n: { color: "pink" } });
    await asha.isClosed(code);
    await olga.allSaved();
    expect(olga.closedWith).toBeUndefined();
    const after = { n: { ...before.n, color: "pink" } };
    expect(olga.objects).toEqual(after);
    expect(await boardInDatabase(api, boardId)).toEqual(after);
    expect(await savedRows(api, boardId)).toBe(rows + 1);
  });

  it("never lets an import from a browser that hasn't seen the board replace a shared object", async () => {
    // Which of the two copies Yjs would pick depends on random session numbers, so try several.
    const { asha, olga, boardId } = await start();
    for (let i = 0; i < 6; i++) {
      const blank = new Y.Doc();
      importObjects(blank, [note("n", { text: "old local copy" })]);
      const tab = i === 0 ? asha : await connected(api, boardId, { token: await tokenOf(boardId) });
      tab.send(Y.encodeStateAsUpdate(blank));
      await expect.poll(() => tab.closedWith ?? tab.saved).toBeGreaterThan(0);
    }
    olga.edit({ later: note("later") });
    await olga.allSaved();
    expect((await boardInDatabase(api, boardId)).n!.text).toBe("shared work");
    expect(olga.text("n")).toBe("shared work");
  });
  /** A fresh editor for the board. */
  async function tokenOf(boardId: string) {
    const user = await createUser(api);
    await api.db.boardMember.create({ data: { boardId, userId: user.id, role: "EDITOR" } });
    return user.token;
  }

  it("accepts object types and fields it doesn't know", async () => {
    const { asha, boardId } = await start();
    asha.send(change(asha, (doc) => importObjects(doc, [{ id: "f", type: "hologram", title: "Later" } as { id: string }, { ...note("k"), locked: true } as never])));
    await asha.allSaved();
    const doc = new Y.Doc();
    for (const { data } of await api.db.boardUpdate.findMany({ where: { boardId } })) Y.applyUpdate(doc, data);
    expect(objectsIn(doc).get("f")!.toJSON()).toMatchObject({ type: "hologram", title: "Later" });
    expect(objectsIn(doc).get("k")!.get("locked")).toBe(true);
  });

  it("cuts off messages that are far too big", async () => {
    const { asha, olga } = await start();
    asha.send(new Uint8Array(6 * 1024 * 1024));
    await asha.isClosed(1009);
    expect(olga.closedWith).toBeUndefined();
  });
});
