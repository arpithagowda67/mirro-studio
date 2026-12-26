import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { startApi, type TestApi } from "../../server/test/helpers.ts";
import { savedRows, setupBoard } from "../../server/test/live-helpers.ts";
import { describeObject, matching, mentionsIn, openMention, threadsOf, type Comment, type Member } from "../src/canvas/comments.ts";
import { createGestures } from "../src/canvas/gestures.ts";
import { createCanvasStore } from "../src/canvas/store.ts";
import type { CanvasObject } from "../src/canvas/types.ts";
import { closeEveryone, openCanvas } from "./live-helpers.ts";

const note = (id: string, x = 0): CanvasObject => ({ id, type: "sticky", x, y: 0, w: 100, h: 100, z: 1, text: "", color: "yellow" });

it("puts replies under their comment, and one whose thread is missing on its own", () => {
  const comment = (id: string, parentId: string | null = null): Comment =>
    ({ id, parentId, objectId: null, body: id, createdAt: "", edited: false, resolvedAt: null, author: { id: "a", name: "Ann", color: "#000" }, mentions: [] });
  const threads = threadsOf([comment("lost", "too old"), comment("a"), comment("b"), comment("a1", "a"), comment("b1", "b"), comment("a2", "a")]);
  expect(threads.map(({ first, replies }) => [first.id, ...replies.map(({ id }) => id)])).toEqual([["lost"], ["a", "a1", "a2"], ["b", "b1"]]);
});

describe("selecting without the right to edit", () => {
  function setup(readOnly = true) {
    const store = createCanvasStore({ a: note("a"), b: note("b", 200) }, readOnly);
    const s = () => store.getState();
    const gestures = createGestures(store, () => undefined);
    const drag = (objectId: string | undefined, ...points: [number, number][]) => {
      const [first, ...rest] = points.map(([x, y]) => ({ x, y }));
      gestures.press({ pointerId: 1, point: first!, objectId });
      for (const point of rest) gestures.move(1, point);
      gestures.release(1, rest.at(-1) ?? first!, 0);
    };
    return { store, s, gestures, drag };
  }

  it("a click selects an object, and a click beside it none", () => {
    const { s, drag } = setup();
    drag("a", [50, 50], [51, 52]);
    expect(s().selected).toEqual(["a"]);
    drag("b", [250, 50]);
    expect(s().selected).toEqual(["b"]);
    drag(undefined, [500, 500]);
    expect(s().selected).toEqual([]);
  });

  it("a drag moves only the view and keeps the selection, even if it ends where it began", () => {
    const { s, drag } = setup();
    drag("a", [50, 50]);
    drag("b", [250, 50], [300, 80]);
    expect(s()).toMatchObject({ selected: ["a"], viewport: { x: 50, y: 30 } });
    drag("b", [250, 50], [300, 80], [250, 50]);
    expect(s().selected).toEqual(["a"]);
    expect(s().objects).toEqual({ a: note("a"), b: note("b", 200) });
  });

  it("pinching and panning with Space or the middle button select nothing", () => {
    const { store, s, gestures, drag } = setup();
    gestures.press({ pointerId: 1, point: { x: 50, y: 50 }, objectId: "a" });
    gestures.press({ pointerId: 2, point: { x: 90, y: 50 }, objectId: "a" });
    gestures.release(2, { x: 90, y: 50 }, 0);
    gestures.release(1, { x: 50, y: 50 }, 0);
    gestures.press({ pointerId: 1, point: { x: 50, y: 50 }, objectId: "a", middleButton: true });
    gestures.release(1, { x: 50, y: 50 }, 0);
    store.setState({ spaceHeld: true });
    drag("a", [50, 50]);
    expect(s().selected).toEqual([]);
  });

  it("nothing that is done with the selection changes the object", () => {
    const { s, drag } = setup();
    drag("a", [50, 50]);
    // Twice, as a double click would start typing for an editor.
    drag("a", [50, 50]);
    s().startEdit("a");
    s().moveSelected(10, 10, false);
    s().setColor("blue");
    s().duplicateSelected();
    s().deleteSelected();
    expect(s()).toMatchObject({ editingId: null, pending: null, tool: "hand" });
    expect(s().objects).toEqual({ a: note("a"), b: note("b", 200) });
  });

  it("editors with the hand tool still select nothing", () => {
    const { s, drag } = setup(false);
    s().setTool("hand");
    drag("a", [50, 50]);
    expect(s().selected).toEqual([]);
  });
});

describe("mentions", () => {
  const person = (name: string, id = name): Member => ({ id, name, email: `${id}@example.test` });
  const [ann, annLee, bo, zoe] = [person("Ann"), person("Ann Lee"), person("Bo"), person("Zoë")] as [Member, Member, Member, Member];
  const members = [ann, annLee, bo, zoe];
  const names = (text: string) => mentionsIn(text, members, new Set()).map(({ name }) => name);

  it("finds names after an @, and only whole ones", () => {
    expect(names("@Ann and @bo, see @Zoë!")).toEqual(["Ann", "Bo", "Zoë"]);
    expect(names("@Ann Lee")).toEqual(["Ann Lee"]);
    expect(names("@Ann Leeward")).toEqual(["Ann"]);
    expect(names("@Anna @Bob Ann mail@Bo @")).toEqual([]);
    expect(names("@Bo @Bo")).toEqual(["Bo"]);
  });

  it("among people with the same name, takes only the one that was chosen", () => {
    const twins = [person("Sam", "1"), person("Sam", "2")];
    expect(mentionsIn("@Sam", twins, new Set())).toEqual([]);
    expect(mentionsIn("@Sam", twins, new Set(["2"]))).toEqual([twins[1]]);
    expect(mentionsIn("Sam", twins, new Set(["2"]))).toEqual([]);
  });

  it("offers names while one is typed", () => {
    expect(openMention("Hi @an", 6)).toEqual({ start: 3, query: "an" });
    expect(openMention("@", 1)).toEqual({ start: 0, query: "" });
    for (const [text, cursor] of [["", 0], ["Hi", 2], ["me@home", 7], ["@a\nb", 4], ["@an", 0]] as const) expect(openMention(text, cursor)).toBeNull();
    expect(matching(members, "le")).toEqual([annLee]);
    expect(matching(members, "")).toEqual(members);
  });

  it("describes an object in a few words", () => {
    expect(describeObject({ ...note("a"), text: " Buy\n milk " })).toBe("Note “Buy milk”");
    expect(describeObject({ ...note("a"), type: "connector" })).toBe("Arrow");
    expect(describeObject({ ...note("a"), text: "🙂".repeat(50) })).toBe(`Note “${"🙂".repeat(40)}…”`);
  });
});

describe("on a live board", () => {
  let api: TestApi;
  beforeAll(async () => {
    api = await startApi();
  });
  afterAll(() => api.stop());
  afterEach(closeEveryone);

  it("everyone hears of a new comment and stays connected, with their role and edits as they were", async () => {
    const { boardId, editor, commenter } = await setupBoard(api);
    const [asha, chitra] = await Promise.all([openCanvas(api, boardId, editor), openCanvas(api, boardId, commenter)]);
    const id = asha.add();
    await asha.allSaved();
    await expect.poll(() => chitra.s().objects[id]).toBeDefined();
    const connections = asha.network.connections;
    const rows = await savedRows(api, boardId);
    chitra.s().select([id]);
    const { status } = await api.call("POST", `/boards/${boardId}/comments`, commenter.token, { id: randomUUID(), objectId: id, body: "Nice" });
    expect(status).toBe(201);
    for (const person of [asha, chitra]) await expect.poll(() => person.status().commentNews).toBe(1);
    expect(asha.status()).toMatchObject({ connected: true, role: "EDITOR", editable: true });
    expect(chitra.status()).toMatchObject({ connected: true, role: "COMMENTER", editable: false });
    expect(await savedRows(api, boardId)).toBe(rows);
    asha.type(id, "Still works");
    await expect.poll(() => chitra.text(id)).toBe("Still works");
    expect(asha.network.connections).toBe(connections);
  });
});
