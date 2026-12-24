import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { byStackingOrder, LIMITS } from "@mirro/board";
import { startApi, testUrl, type TestApi } from "../../server/test/helpers.ts";
import { boardInDatabase } from "../../server/test/live-helpers.ts";
import { createGestures } from "../src/canvas/gestures.ts";
import { createCanvasStore, type CanvasStore } from "../src/canvas/store.ts";
import type { CanvasObject, Objects, Point } from "../src/canvas/types.ts";
import { closeEveryone, openCanvas } from "./live-helpers.ts";

const object = (id: string, fields: Partial<CanvasObject> = {}): CanvasObject => ({
  id, type: "sticky", x: 0, y: 0, w: 50, h: 50, z: 1, text: "", color: "yellow", ...fields,
});
/** A frame from (0, 0) to (400, 300) with things in, across and outside it. */
const board = (): Objects => Object.fromEntries([
  object("frame", { type: "frame", w: 400, h: 300, z: 9, text: "Ideas", color: "slate" }),
  object("in", { x: 100, y: 100 }),
  object("corner", { x: 350, y: 250 }),
  object("across", { x: 380, y: 100 }),
  object("outside", { x: 500, y: 100 }),
  object("arrow", { type: "connector", x: 200, y: 200, w: -100, h: -50 }),
  object("arrowOut", { type: "connector", x: 200, y: 200, w: 300, h: 0 }),
  object("inner", { type: "frame", x: 10, y: 150, w: 80, h: 80 }),
].map((o) => [o.id, o]));

function drive(store: CanvasStore) {
  const s = () => store.getState();
  const gestures = createGestures(store, () => undefined);
  return {
    s, gestures,
    drag(from: Point, to: Point, press: { objectId?: string; handle?: "nw" | "se" } = {}) {
      gestures.press({ pointerId: 1, point: from, ...press });
      gestures.move(1, { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
      gestures.move(1, to);
      gestures.release(1, to, 0);
    },
    /** Where everything is that isn't where it was at first. */
    moved: () => Object.fromEntries(Object.values(s().objects).flatMap((o) => {
      const [dx, dy] = [o.x - board()[o.id]!.x, o.y - board()[o.id]!.y];
      return dx || dy ? [[o.id, [dx, dy]]] : [];
    })),
  };
}
const setup = (readOnly = false) => drive(createCanvasStore(board(), readOnly));
const all = (by: [number, number], ...ids: string[]) => Object.fromEntries(ids.map((id) => [id, by]));
const CONTENTS = ["in", "corner", "arrow", "inner"];

describe("moving a frame", () => {
  it("takes along what is completely inside, in one undo step", () => {
    const t = setup();
    t.drag({ x: 5, y: 5 }, { x: 35, y: 65 }, { objectId: "frame" });
    expect(t.moved()).toEqual(all([30, 60], "frame", ...CONTENTS));
    expect(t.s().selected).toEqual(["frame"]);
    t.s().undo();
    expect(t.moved()).toEqual({});
    expect(t.s().canUndo).toBe(false);
    t.s().redo();
    expect(t.moved()).toEqual(all([30, 60], "frame", ...CONTENTS));
  });

  it("doesn't pick up what it passes over", () => {
    const t = setup();
    t.gestures.press({ pointerId: 1, point: { x: 5, y: 5 }, objectId: "frame" });
    t.gestures.move(1, { x: 155, y: 5 }); // Now "outside" and "across" lie inside it.
    t.gestures.move(1, { x: 305, y: 5 });
    t.gestures.release(1, { x: 305, y: 5 }, 0);
    expect(t.moved()).toEqual(all([300, 0], "frame", ...CONTENTS));
  });

  it("moves contents once, also when they are selected too", () => {
    const t = setup();
    t.s().select(["frame", "in", "outside"]);
    t.drag({ x: 5, y: 5 }, { x: 25, y: 5 }, { objectId: "frame" });
    expect(t.moved()).toEqual(all([20, 0], "frame", "outside", ...CONTENTS));
  });

  it("Escape puts everything back", () => {
    const t = setup();
    t.gestures.press({ pointerId: 1, point: { x: 5, y: 5 }, objectId: "frame" });
    t.gestures.move(1, { x: 100, y: 100 });
    t.gestures.escape();
    expect(t.moved()).toEqual({});
    expect(t.s().canUndo).toBe(false);
  });

  it("arrow keys do the same, and holding one is one step that picks up nothing on the way", () => {
    const t = setup();
    t.s().select(["frame"]);
    t.s().moveSelected(10, 0, false);
    for (let i = 0; i < 30; i++) t.s().moveSelected(10, 0, true);
    expect(t.moved()).toEqual(all([310, 0], "frame", ...CONTENTS));
    t.s().undo();
    expect(t.moved()).toEqual({});
  });

  it("moving something else in it leaves the frame where it is", () => {
    const t = setup();
    t.drag({ x: 110, y: 110 }, { x: 130, y: 110 }, { objectId: "in" });
    expect(t.moved()).toEqual(all([20, 0], "in"));
  });

  it("a viewer can't move it", () => {
    const t = setup(true);
    t.drag({ x: 5, y: 5 }, { x: 35, y: 65 }, { objectId: "frame" });
    t.s().select(["frame"]);
    t.s().moveSelected(5, 5, false);
    expect(t.moved()).toEqual({});
  });
});

describe("other work with a frame", () => {
  it("resizing changes only the frame", () => {
    const t = setup();
    t.s().select(["frame"]);
    t.drag({ x: 0, y: 0 }, { x: -50, y: -40 }, { handle: "nw" });
    expect(t.s().objects.frame).toMatchObject({ x: -50, y: -40, w: 450, h: 340 });
    expect(t.moved()).toEqual(all([-50, -40], "frame"));
    // What it covers now moves with it.
    t.drag({ x: 400, y: 300 }, { x: 460, y: 300 }, { handle: "se" });
    t.drag({ x: -45, y: -35 }, { x: -35, y: -35 }, { objectId: "frame" });
    expect(t.moved().across).toEqual([10, 0]);
  });

  it("deleting removes only the frame; undo brings it back", () => {
    const t = setup();
    t.s().select(["frame"]);
    t.s().deleteSelected();
    expect(Object.keys(t.s().objects)).toEqual(Object.keys(board()).filter((id) => id !== "frame"));
    expect(t.moved()).toEqual({});
    t.s().undo();
    expect(t.s().objects).toEqual(board());
  });

  it("is drawn with its tool, behind everything, and never too small for its title", () => {
    const t = setup();
    t.s().setTool("frame");
    t.drag({ x: 600, y: 600 }, { x: 900, y: 610 });
    const frame = t.s().objects[t.s().selected[0]!]!;
    expect(frame).toMatchObject({ type: "frame", x: 600, y: 600, w: 300, h: 40 });
    expect(t.s().tool).toBe("select");
    const order = Object.values(t.s().objects).sort(byStackingOrder);
    expect(order.slice(0, 3).every((o) => o.type === "frame")).toBe(true);
    expect(order.slice(3).some((o) => o.type === "frame")).toBe(false);
    // A click makes one of the usual size.
    t.s().setTool("frame");
    t.drag({ x: 1000, y: 1000 }, { x: 1000, y: 1000 });
    expect(t.s().objects[t.s().selected[0]!]).toMatchObject({ w: 480, h: 320 });
  });

  it("a box selection inside it selects the notes, around it the frame as well", () => {
    const t = setup();
    t.drag({ x: 95, y: 95 }, { x: 160, y: 160 });
    expect(t.s().selected.sort()).toEqual(["arrow", "in"]);
    t.drag({ x: -10, y: -10 }, { x: 410, y: 310 });
    expect(t.s().selected).toContain("frame");
  });

  it("its title can be changed", () => {
    const t = setup();
    t.s().startEdit("frame");
    t.s().preview({ frame: { text: "Plans" } });
    t.s().finishEdit();
    expect(t.s().objects.frame!.text).toBe("Plans");
  });
});

describe("on a shared board", () => {
  let api: TestApi;
  beforeAll(async () => {
    api = await startApi(testUrl, undefined, undefined, { ENABLE_EVAL_API: "true" });
  });
  afterAll(() => api.stop());
  afterEach(closeEveryone);

  async function start() {
    const { body } = await api.call("POST", "/eval/session");
    const [boardId, owner, editor] = [body.board_id as string, body.owner_token as string, body.editor_token as string];
    const [olga, asha] = await Promise.all([owner, editor].map((token) => openCanvas(api, boardId, { token })));
    const create = async (object: object) =>
      (await api.call("POST", `/boards/${boardId}/objects`, owner, object)).body.id as string;
    return { boardId, owner, olga: olga!, asha: asha!, create };
  }

  it("a frame made through the API moves on the canvas with its contents, for everyone and after reopening", async () => {
    const { boardId, owner, olga, asha, create } = await start();
    const frame = await create({ type: "frame", x: 0, y: 0, w: 400, h: 300, text: "Ideas" });
    const inside = await create({ type: "sticky", x: 100, y: 100, w: 50, h: 50 });
    const across = await create({ type: "rect", x: 380, y: 100, w: 50, h: 50 });
    await expect.poll(() => asha.s().objects[across]).toBeDefined();
    const at = (person: typeof asha) => [frame, inside, across].map((id) => person.s().objects[id]!.x);

    const pointer = drive(asha.store);
    pointer.gestures.press({ pointerId: 1, point: { x: 5, y: 5 }, objectId: frame });
    pointer.gestures.move(1, { x: 105, y: 5 });
    // Olga sees both on their way before the drag ends.
    await expect.poll(() => [...olga.s().previews.keys()].sort()).toEqual([frame, inside].sort());
    // Someone else's work in the frame during the drag survives.
    olga.type(inside, "hello");
    pointer.gestures.release(1, { x: 105, y: 5 }, 0);
    await expect.poll(() => at(olga)).toEqual([100, 100 + 100, 380]);
    await asha.allSaved();
    const stored = await boardInDatabase(api, boardId);
    expect(stored[inside]).toMatchObject({ x: 200, text: "hello" });
    await (await openCanvas(api, boardId, { token: owner })).shows(stored);

    // One step takes all of it back, without touching what Olga wrote.
    asha.s().undo();
    await expect.poll(() => at(olga)).toEqual([0, 100, 380]);
    expect(olga.text(inside)).toBe("hello");
  });

  it("two people drag the frame and a note in it at once: everyone ends up with the same board", async () => {
    const { boardId, olga, asha, create } = await start();
    const frame = await create({ type: "frame", x: 0, y: 0, w: 400, h: 300 });
    const inside = await create({ type: "sticky", x: 100, y: 100, w: 50, h: 50 });
    await Promise.all([olga, asha].map((p) => expect.poll(() => p.s().objects[inside]).toBeDefined()));
    drive(asha.store).drag({ x: 5, y: 5 }, { x: 55, y: 5 }, { objectId: frame });
    drive(olga.store).drag({ x: 110, y: 110 }, { x: 110, y: 160 }, { objectId: inside });
    await Promise.all([olga.allSaved(), asha.allSaved()]);
    const stored = await boardInDatabase(api, boardId);
    expect(stored[frame]).toMatchObject({ x: 50, y: 0 });
    expect([[150, 100], [100, 150]]).toContainEqual([stored[inside]!.x, stored[inside]!.y]);
    await olga.shows(stored);
    await asha.shows(stored);
  });

  it("deleting a shared frame keeps its contents; late API changes don't bring it back", async () => {
    const { boardId, owner, olga, asha, create } = await start();
    const frame = await create({ type: "frame", x: 0, y: 0, w: 400, h: 300 });
    const inside = await create({ type: "sticky", x: 100, y: 100, w: 50, h: 50 });
    await expect.poll(() => asha.s().objects[inside]).toBeDefined();
    asha.remove(frame);
    await asha.allSaved();
    expect((await api.call("PATCH", `/boards/${boardId}/objects/${frame}`, owner, { x: 5 })).status).toBe(404);
    await expect.poll(() => Object.keys(olga.s().objects)).toEqual([inside]);
    asha.s().undo();
    await expect.poll(() => Object.keys(olga.s().objects).sort()).toEqual([frame, inside].sort());
  });
});

it("on a board with an object at the very top, people can still add, duplicate and undo", async () => {
  const contest = await startApi(testUrl, undefined, undefined, { ENABLE_EVAL_API: "true" });
  try {
    const { board_id: boardId, editor_token: token } = (await contest.call("POST", "/eval/session")).body;
    const asha = await openCanvas(contest, boardId, { token });
    const s = asha.s;
    s().edit({ top: object("top", { z: LIMITS.coordinate }) });
    const mine = asha.add();
    // At the limit, copies still lie on each other in the order of the originals.
    const originals = Array.from({ length: 6 }, (_, i) => object(`o${i}`, { z: i + 1, text: `${i}` }));
    s().edit(Object.fromEntries(originals.map((o) => [o.id, o])));
    s().select(originals.map((o) => o.id).reverse());
    s().duplicateSelected();
    const copies = s().selected.map((id) => s().objects[id]!);
    expect([...copies].sort(byStackingOrder).map((o) => o.text)).toEqual(["0", "1", "2", "3", "4", "5"]);
    await asha.allSaved();
    expect(asha.status()).toMatchObject({ role: "EDITOR", connected: true, ended: null });
    // And so can the API, on the same board.
    const { status, body } = await contest.call("POST", `/boards/${boardId}/objects`, token, { type: "sticky" });
    expect(status).toBe(201);
    await expect.poll(() => s().objects[body.id]?.z).toBe(LIMITS.coordinate);
    expect(await boardInDatabase(contest, boardId)).toEqual(s().objects);
    s().undo();
    await asha.allSaved();
    expect(Object.keys(await boardInDatabase(contest, boardId)).sort()).toEqual(["top", mine, body.id, ...originals.map((o) => o.id)].sort());
  } finally {
    closeEveryone();
    await contest.stop();
  }
});
