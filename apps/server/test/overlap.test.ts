import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import * as Y from "yjs";
import { CLOSE, importObjects } from "@mirro/board";
import { startApi, testUrl, type TestApi } from "./helpers.ts";
import { boardInDatabase, change, connected, note, savedRows, setupBoard } from "./live-helpers.ts";

// While a new version is deployed, the old server goes on for a minute or two with the people who are
// already connected, and the new one gets everyone else. Both have the same board open.

const EVERY = 10;
// So long that no test passes only because of the regular look for other edits.
const start = (syncEveryMs = 600_000) => startApi(testUrl, undefined, { snapshotEvery: EVERY, syncEveryMs }, { ENABLE_EVAL_API: "true" });

let before: TestApi;
let after: TestApi;
let t: Awaited<ReturnType<typeof setupBoard>>;
beforeAll(async () => {
  [before, after] = await Promise.all([start(), start()]);
});
afterAll(() => Promise.all([before.stop(), after.stop()]));
beforeEach(async () => {
  t = await setupBoard(before);
});

const objectsPath = () => `/boards/${t.boardId}/objects`;
const idsFrom = async (api: TestApi) =>
  ((await api.call("GET", objectsPath(), t.viewer.token)).body.objects as { id: string }[]).map(({ id }) => id).sort();

/** Asha on the old server and Olga on the new one, on a board with the note `n`. */
async function bothOpen() {
  const asha = await connected(before, t.boardId, t.editor);
  asha.edit({ n: note("n", { text: "plan" }) });
  await asha.allSaved();
  const olga = await connected(after, t.boardId, t.owner);
  await olga.shows(asha.objects);
  return { asha, olga };
}

it("each server takes in what the other saved before it saves, and shows it to people there", async () => {
  const { asha, olga } = await bothOpen();
  const vik = await connected(after, t.boardId, t.viewer);
  asha.edit({ old: note("old") });
  await asha.allSaved();
  olga.edit({ new: note("new") });
  await olga.allSaved();
  await olga.shows({ n: expect.anything(), old: note("old"), new: note("new") });
  await vik.shows(olga.objects);
  asha.edit({ n: { x: 50 } });
  await asha.allSaved();
  await asha.shows(await boardInDatabase(before, t.boardId));
  expect(Object.keys(asha.objects).sort()).toEqual(["n", "new", "old"]);
});

it("different fields and text of one note, changed on both servers at once, all stay", async () => {
  const { asha, olga } = await bothOpen();
  for (let i = 1; i <= 15; i++) {
    asha.edit({ n: { w: 200 + i } });
    olga.edit({ n: { h: 300 + i } });
    asha.type("n", `<${asha.text("n")}`);
    olga.type("n", `${olga.text("n")}>`);
  }
  await Promise.all([asha.allSaved(), olga.allSaved()]);
  const board = await boardInDatabase(before, t.boardId);
  expect(board.n).toMatchObject({ w: 215, h: 315, text: `${"<".repeat(15)}plan${">".repeat(15)}` });
  // Anyone who opens the board on either server gets exactly this.
  for (const api of [before, after]) await (await connected(api, t.boardId, t.viewer)).shows(board);
  expect(asha.closedWith ?? olga.closedWith).toBeUndefined();
});

it("many edits on both, from canvas and API, past several snapshots: nothing confirmed is lost", async () => {
  const { asha, olga } = await bothOpen();
  const confirmed: string[] = [];
  const work = async (api: TestApi, tab: typeof asha, name: string) => {
    for (let i = 0; i < 25; i++) {
      tab.edit({ [`${name}${i}`]: note(`${name}${i}`) });
      const { status, body } = await api.call("POST", objectsPath(), t.owner.token, { type: "rect", text: name });
      expect(status).toBe(201);
      confirmed.push(body.id);
      await tab.allSaved();
    }
  };
  await Promise.all([work(before, asha, "a"), work(after, olga, "o")]);
  expect(await before.db.boardSnapshot.count({ where: { boardId: t.boardId } })).toBeGreaterThan(0);
  const all = ["n", ...confirmed, ...Array.from({ length: 25 }, (_, i) => [`a${i}`, `o${i}`]).flat()].sort();
  expect(Object.keys(await boardInDatabase(before, t.boardId)).sort()).toEqual(all);
  expect(await idsFrom(before)).toEqual(all);
  expect(await idsFrom(after)).toEqual(all);
});

it("a server whose missing edits were already folded into snapshots loads the board again", async () => {
  const { asha, olga } = await bothOpen();
  // Enough on the new server alone for two snapshots and the removal of edits.
  for (let i = 0; i < 4 * EVERY; i++) {
    olga.edit({ [`o${i}`]: note(`o${i}`) });
    await olga.allSaved();
  }
  // The first edit is gone, and so are ones that the old server has never seen.
  const { lastUpdateId } = (await before.db.boardSnapshot.findFirst({ where: { boardId: t.boardId }, orderBy: { lastUpdateId: "asc" } }))!;
  await expect.poll(() => before.db.boardUpdate.count({ where: { boardId: t.boardId, id: { lte: lastUpdateId } } })).toBe(0);
  expect(await savedRows(before, t.boardId)).toBeLessThan(8 * EVERY);
  asha.edit({ mine: note("mine") });
  await asha.allSaved();
  await asha.shows(await boardInDatabase(before, t.boardId));
  expect(Object.keys(asha.objects)).toHaveLength(4 * EVERY + 2);
});

it("also when nothing about the remaining edits shows that others are missing", async () => {
  const { asha } = await bothOpen();
  // Every note comes from a tab of its own, so none builds on another.
  for (let i = 0; i < 16; i++) {
    const tab = await connected(after, t.boardId, t.owner);
    tab.edit({ [`o${i}`]: note(`o${i}`) });
    await tab.allSaved();
    await tab.disconnect();
  }
  // The first of them is no longer among the edits.
  const hasFirst = async () => {
    const rows = await before.db.boardUpdate.findMany({ where: { boardId: t.boardId } });
    return rows.some(({ data }) => Buffer.from(data).includes("o0"));
  };
  await expect.poll(hasFirst).toBe(false);
  asha.edit({ mine: note("mine") });
  await asha.allSaved();
  await asha.shows(await boardInDatabase(before, t.boardId));
  expect(Object.keys(asha.objects)).toHaveLength(18);
});

it("people who only watch see the other server's edits shortly after", async () => {
  const server = await start(50);
  try {
    const vik = await connected(server, t.boardId, t.viewer);
    const asha = await connected(before, t.boardId, t.editor);
    asha.edit({ n: note("n") });
    await vik.shows({ n: note("n") });
    asha.edit({ n: null });
    await vik.shows({});
  } finally {
    await server.stop();
  }
});

it("a request for the objects answers with the other server's edits too", async () => {
  const { asha } = await bothOpen();
  expect(await idsFrom(after)).toEqual(["n"]);
  asha.edit({ m: note("m") });
  await asha.allSaved();
  expect(await idsFrom(after)).toEqual(["m", "n"]);
  // And a change made there builds on it.
  expect((await after.call("PATCH", `${objectsPath()}/m`, t.owner.token, { x: 7 })).status).toBe(200);
  await expect.poll(async () => (await boardInDatabase(before, t.boardId)).m?.x).toBe(7);
});

it("Delete wins over a late edit on the other server, and only the one who deleted can undo it", async () => {
  const { asha, olga } = await bothOpen();
  asha.edit({ n: null });
  await asha.allSaved();
  olga.edit({ n: { color: "pink" } }); // She hasn't heard of it.
  await olga.allSaved();
  await olga.shows({});
  const forged = change(olga, (doc) => doc.getMap<Y.Map<unknown>>("objects").get("n")!.forEach((_, key, map) => /delet/i.test(key) && map.delete(key)));
  if (forged.length > 2) olga.send(forged);
  expect(await boardInDatabase(before, t.boardId)).toEqual({});
  asha.history.undo();
  await asha.allSaved();
  expect(await boardInDatabase(before, t.boardId)).toHaveProperty("n");
});

it("nobody can write in the name of a session that the other server knows", async () => {
  const { asha } = await bothOpen();
  const mallory = await connected(after, t.boardId, t.owner);
  asha.edit({ mine: note("mine") });
  await asha.allSaved();
  mallory.send(change(asha, (doc) => importObjects(doc, [note("forged")]), asha.doc.clientID));
  await mallory.isClosed(CLOSE.forged);
  expect(await boardInDatabase(before, t.boardId)).not.toHaveProperty("forged");
});

it("when the old server stops, everyone goes on at the new one with nothing refused or lost", async () => {
  const old = await start();
  const olga = await connected(after, t.boardId, t.owner);
  const [asha, chitra] = await Promise.all([connected(old, t.boardId, t.editor), connected(old, t.boardId, t.owner)]);
  asha.edit({ old: note("old") });
  olga.edit({ new: note("new") });
  await Promise.all([asha.allSaved(), olga.allSaved()]);
  // Olga's note is there too if it was saved first.
  await chitra.shows(expect.objectContaining({ old: note("old") }));
  asha.edit({ last: note("last") });
  await old.stop();
  await Promise.all([asha.isClosed(CLOSE.restarting), chitra.isClosed(CLOSE.restarting)]);
  await Promise.all([asha.connect(after), chitra.connect(after)]);
  // Someone who hasn't made this note changes it. The new server must know it by then.
  chitra.edit({ old: { x: 250 } });
  await Promise.all([asha.allSaved(), chitra.allSaved()]);
  const board = { old: note("old", { x: 250 }), new: note("new"), last: note("last") };
  for (const tab of [asha, chitra, olga]) await tab.shows(board);
  expect(await boardInDatabase(before, t.boardId)).toEqual(board);
});

it("an old copy is imported on one server only, and people on both can go on", async () => {
  const { asha, olga } = await bothOpen();
  asha.edit({ m: note("m") });
  await asha.allSaved();
  const copy = { objects: [{ ...note("0b8f5f0e-7c1b-4c56-9c39-3b1f0d6f2a11"), text: "from before" }] };
  const answers = await Promise.all([before, after].map((api) => api.call("POST", `/boards/${t.boardId}/import`, t.owner.token, copy)));
  expect(answers.map(({ status }) => status)).toEqual([200, 200]);
  expect(answers.map(({ body }) => body.added).sort()).toEqual([0, 1]);
  await olga.shows(await boardInDatabase(before, t.boardId));
  await asha.shows(await boardInDatabase(before, t.boardId));
});
