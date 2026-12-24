import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startApi, type TestApi } from "../../server/test/helpers.ts";
import { boardInDatabase, savedRows, setupBoard } from "../../server/test/live-helpers.ts";
import { drawnByOthers, withPreview } from "../src/canvas/presence.ts";
import { closeEveryone, openCanvas, type Person } from "./live-helpers.ts";

// Cursors, selections and drags between real canvases, against the real server and database.

let api: TestApi;
let people: Awaited<ReturnType<typeof setupBoard>>;
let boardId: string;
let asha: Person;
let olga: Person;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  people = await setupBoard(api);
  boardId = people.boardId;
  [asha, olga] = await Promise.all([openCanvas(api, boardId, people.editor), openCanvas(api, boardId, people.owner)]);
});
afterEach(closeEveryone);

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const seen = (by: Person, name: string) => by.s().people.find((person) => person.name === name);
/** Where someone sees an object, including drags by others. */
const shown = (by: Person, id: string) => withPreview(by.s().objects[id]!, by.s().previews.get(id));
const point = (person: Person, x: number, y: number) => person.store.setState({ pointer: { x, y } });

/** A note that both have. */
async function sharedNote() {
  const id = asha.add();
  await asha.allSaved();
  await expect.poll(() => olga.s().objects[id]).toBeDefined();
  return id;
}

it("shows a cursor at the same place on the board, whatever part of it each person sees", async () => {
  asha.store.setState({ viewport: { x: 100, y: 50, zoom: 2 } });
  olga.store.setState({ viewport: { x: -300, y: 0, zoom: 0.5 } });
  point(asha, 120, 70);
  await expect.poll(() => seen(olga, "Asha")?.cursor).toEqual({ x: 10, y: 10 });
  // Scrolling moves the board under a pointer that stays where it is.
  asha.s().pan(-20, 0);
  await expect.poll(() => seen(olga, "Asha")?.cursor).toEqual({ x: 20, y: 10 });
  asha.store.setState({ pointer: null });
  await expect.poll(() => seen(olga, "Asha")?.cursor).toBeNull();
});

it("shows what others have selected", async () => {
  const id = await sharedNote();
  asha.s().select([id]);
  await expect.poll(() => seen(olga, "Asha")?.selected).toEqual([id]);
  expect(olga.s().selected).toEqual([]);
  olga.remove(id);
  await expect.poll(() => seen(olga, "Asha")?.selected).toEqual([]);
});

describe("drags", () => {
  it("a move is shown while it lasts, saved once, and never jumps back on release", async () => {
    const id = await sharedNote();
    const rows = await savedRows(api, boardId);
    const history: number[] = [];
    olga.store.subscribe(() => void history.push(shown(olga, id).x));
    asha.s().begin();
    for (let x = 1; x <= 40; x++) {
      asha.s().preview({ [id]: { x: x * 5, y: 0 } });
      await pause(5);
    }
    await expect.poll(() => shown(olga, id).x).toBe(200);
    // Only the picture moved: not the object, not the document, not the database, and there is nothing to undo.
    expect(olga.s().objects[id]!.x).toBe(0);
    expect(olga.s().canUndo).toBe(false);
    expect(await savedRows(api, boardId)).toBe(rows);
    asha.s().preview({ [id]: { x: 210, y: 0 } });
    asha.s().commit();
    await expect.poll(() => olga.s().objects[id]!.x).toBe(210);
    await expect.poll(() => olga.s().previews.size).toBe(0);
    expect(history).toEqual([...history].sort((a, b) => a - b));
    expect(new Set(history).size).toBeGreaterThan(3);
    expect(await savedRows(api, boardId)).toBe(rows + 1);
    asha.s().undo();
    await expect.poll(() => shown(olga, id).x).toBe(0);
  });

  it("a resize shows the new size, and cancelling puts it back without saving anything", async () => {
    const id = await sharedNote();
    const rows = await savedRows(api, boardId);
    asha.s().begin();
    asha.s().preview({ [id]: { x: -20, y: 0, w: 120, h: 150 } });
    await expect.poll(() => shown(olga, id)).toMatchObject({ x: -20, w: 120, h: 150 });
    asha.s().cancel();
    await expect.poll(() => olga.s().previews.size).toBe(0);
    expect(shown(olga, id)).toMatchObject({ x: 0, w: 100, h: 100 });
    expect(await savedRows(api, boardId)).toBe(rows);
  });

  it("a shape appears while it is being drawn", async () => {
    asha.s().begin();
    const o = asha.s().build("rect", { x: 0, y: 0, w: 30, h: 20 });
    asha.s().preview({ [o.id]: o });
    const drawn = () => drawnByOthers(olga.s().previews, olga.s().objects);
    await expect.poll(drawn).toMatchObject([{ id: o.id, type: "rect", w: 30, h: 20, color: o.color }]);
    expect(olga.s().objects).toEqual({});
    asha.s().commit();
    await expect.poll(() => olga.s().objects[o.id]).toEqual(o);
    await expect.poll(() => olga.s().previews.size).toBe(0);
    expect(drawn()).toEqual([]);
  });

  it("a very large selection is only shown when it is dropped", async () => {
    const ids = Array.from({ length: 101 }, () => asha.s().build("sticky", { x: 0, y: 0, w: 10, h: 10 }));
    asha.s().edit(Object.fromEntries(ids.map((o) => [o.id, o])));
    await asha.allSaved();
    asha.s().select(ids.map((o) => o.id));
    asha.s().begin();
    asha.s().preview(Object.fromEntries(ids.map((o) => [o.id, { x: 50, y: 0 }])));
    await expect.poll(() => seen(olga, "Asha")?.selected.length).toBe(101);
    expect(olga.s().previews.size).toBe(0);
    asha.s().commit();
    await expect.poll(() => olga.s().objects[ids[0]!.id]!.x).toBe(50);
  });
});

it("a lost connection takes the cursor and drag away; both return with it", async () => {
  const id = await sharedNote();
  point(asha, 10, 10);
  asha.s().select([id]);
  asha.s().begin();
  asha.s().preview({ [id]: { x: 70, y: 0 } });
  await expect.poll(() => shown(olga, id).x).toBe(70);
  await asha.goOffline();
  expect(asha.s().people).toEqual([]);
  await expect.poll(() => olga.s().people).toEqual([]);
  expect(shown(olga, id).x).toBe(0);
  await asha.goOnline();
  await expect.poll(() => seen(olga, "Asha")).toMatchObject({ cursor: { x: 10, y: 10 }, selected: [id] });
  await expect.poll(() => shown(olga, id).x).toBe(70);
  expect(olga.s().people).toHaveLength(1);
  await expect.poll(() => asha.s().people.map((person) => person.name)).toEqual(["Olga"]);
});

it("leaving the board's page removes cursor and selection even while it stays connected", async () => {
  const id = await sharedNote();
  point(asha, 10, 10);
  asha.s().select([id]);
  await expect.poll(() => seen(olga, "Asha")?.selected).toEqual([id]);
  asha.leavePage();
  await expect.poll(() => seen(olga, "Asha")).toMatchObject({ cursor: null, selected: [], drag: [] });
  asha.live.close();
  await expect.poll(() => olga.s().people).toEqual([]);
});

it("losing the right to edit ends the drag for everyone; a viewer still shows a cursor", async () => {
  const id = await sharedNote();
  asha.s().begin();
  asha.s().preview({ [id]: { x: 70, y: 0 } });
  await expect.poll(() => shown(olga, id).x).toBe(70);
  await people.setRole(people.editor, "VIEWER");
  await expect.poll(() => shown(olga, id).x).toBe(0);
  point(asha, 30, 30);
  await expect.poll(() => seen(olga, "Asha")?.cursor).toEqual({ x: 30, y: 30 });
});

it("sends at most about 20 messages a second, and none when nothing changes", async () => {
  await sharedNote();
  await pause(150);
  const sent: unknown[] = [];
  const original = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    if (typeof data === "string") sent.push(data);
    original.call(this, data);
  };
  try {
    const start = Date.now();
    for (let i = 1; i <= 150; i++) {
      point(asha, i, i);
      await pause(4);
    }
    await expect.poll(() => seen(olga, "Asha")?.cursor).toEqual({ x: 150, y: 150 });
    expect(sent.length).toBeGreaterThan(3);
    expect(sent.length).toBeLessThanOrEqual((Date.now() - start) / 50 + 2);
    sent.length = 0;
    point(asha, 150, 150);
    await pause(200);
    expect(sent).toEqual([]);
  } finally {
    WebSocket.prototype.send = original;
  }
});

it("six people point, select and drag at the same time", { timeout: 40_000 }, async () => {
  await Promise.all([people.commenter, people.viewer, people.outsider].map((user) => people.setRole(user, "EDITOR")));
  const others = await Promise.all(
    [people.commenter, people.viewer, people.outsider, people.editor].map((user) => openCanvas(api, boardId, user)),
  );
  const everyone = [asha, olga, ...others];
  const ids = everyone.map((person) => person.add());
  await expect.poll(() => everyone.map((person) => Object.keys(person.s().objects).length)).toEqual(Array(6).fill(6));
  await Promise.all(everyone.map((person) => person.allSaved()));
  const rows = await savedRows(api, boardId);
  everyone.forEach((person, i) => (person.s().select([ids[i]!]), person.s().begin()));
  for (let step = 1; step <= 30; step++) {
    everyone.forEach((person, i) => {
      point(person, step, i);
      person.s().preview({ [ids[i]!]: { x: step * 10, y: i } });
    });
    await pause(10);
  }
  for (const [i, person] of everyone.entries()) {
    await expect.poll(() => ids.map((id) => shown(person, id).x)).toEqual(Array(6).fill(300));
    await expect.poll(() => person.s().people.map(({ cursor }) => cursor!.y).sort()).toEqual([0, 1, 2, 3, 4, 5].filter((y) => y !== i));
    expect(person.s().people.flatMap(({ selected }) => selected).sort()).toEqual(ids.filter((_, own) => own !== i).sort());
  }
  expect(await savedRows(api, boardId)).toBe(rows);
  for (const person of everyone) person.s().commit();
  await Promise.all(everyone.map((person) => person.allSaved()));
  const stored = await boardInDatabase(api, boardId);
  expect(ids.map((id) => stored[id]!.x)).toEqual(Array(6).fill(300));
  for (const person of everyone) {
    await person.shows(stored);
    await expect.poll(() => person.s().previews.size).toBe(0);
  }
  expect((await savedRows(api, boardId)) - rows).toBeLessThanOrEqual(6);
});
