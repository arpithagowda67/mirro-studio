import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { byStackingOrder, importObjects, isAcceptable, LIMITS, readObjects, topZ, writeChanges, writeText, zAbove } from "../src/index.ts";
import { note, openBoard, sync } from "./helpers.ts";

describe("two people editing at once", () => {
  function shared(text = "") {
    const [a, b] = [openBoard(), openBoard()];
    a.edit({ n: note("n", { text }) });
    sync(a, b);
    return [a, b] as const;
  }

  it("keeps changes to different fields and different objects", () => {
    const [a, b] = shared();
    a.edit({ n: { x: 40, y: 0 }, a: note("a") });
    b.edit({ n: { color: "green" }, b: note("b") });
    sync(a, b);
    expect(a.objects).toEqual({ n: note("n", { x: 40, color: "green" }), a: note("a"), b: note("b") });
    expect(b.objects).toEqual(a.objects);
  });

  it("keeps both people's typing in the same note", () => {
    const [a, b] = shared("middle");
    a.type("n", "start middle");
    b.type("n", "middle end");
    sync(a, b);
    expect(a.objects.n!.text).toBe("start middle end");
    expect(b.objects).toEqual(a.objects);
  });

  it("puts a note moved by both where one of them put it", () => {
    for (let i = 0; i < 20; i++) {
      const [a, b] = shared();
      a.edit({ n: { x: 100, y: 0 } });
      b.edit({ n: { x: 0, y: 200 } });
      sync(a, b);
      expect(b.objects).toEqual(a.objects);
      expect(["100,0", "0,200"]).toContain(`${a.objects.n!.x},${a.objects.n!.y}`);
    }
  });

  it("deletes an object that one deletes while the other edits it", () => {
    const [a, b] = shared();
    a.edit({ n: null });
    b.edit({ n: { x: 5 } });
    sync(a, b);
    expect([a.objects, b.objects]).toEqual([{}, {}]);
  });

  it("ignores edits to an object once it is known to be deleted", () => {
    const [a, b] = shared();
    a.edit({ n: null });
    sync(a, b);
    b.edit({ n: { x: 6 } });
    b.type("n", "late");
    sync(a, b);
    expect([a.objects, b.objects]).toEqual([{}, {}]);
  });

  it("gives the same result for updates that arrive twice and out of order", () => {
    const from = new Y.Doc();
    const updates: Uint8Array[] = [];
    from.on("update", (update: Uint8Array) => updates.push(update));
    writeChanges(from, { n: note("n") });
    writeChanges(from, { n: { x: 9 }, m: note("m") });
    writeText(from, "n", "", "hello");
    const to = new Y.Doc();
    for (const update of [...updates.toReversed(), ...updates]) Y.applyUpdate(to, update);
    expect(readObjects(to)).toEqual(readObjects(from));
  });
});

describe("typing while the text changes underneath", () => {
  // What I saw, what I made of it, what it says by now, and the result.
  it.each([
    ["ab", "abc", "ab", "abc"],
    ["hello", "hello A", "hello B", "hello A B"],
    ["one two", "one", "one two three", "one three"],
    ["one two", "two", "one big two", "big two"],
    ["one 2 three", "one three", "one TWO three", "one TWOthree"],
    ["abc", "", "abXc", "X"],
    ["cat", "cut", "cat!", "cut!"],
    ["hi 😀", "hi 😁", "hi 😀!", "hi 😁!"],
    ["😀", "😀😀", "😀", "😀😀"],
  ])("saw %j, wrote %j, but it now says %j -> %j", (before, after, now, result) => {
    const doc = new Y.Doc();
    writeChanges(doc, { n: note("n", { text: now }) });
    writeText(doc, "n", before, after);
    expect(readObjects(doc).n!.text).toBe(result);
  });

  it("sends only the changed letters, not the whole text", () => {
    const doc = new Y.Doc();
    writeChanges(doc, { n: note("n", { text: "x".repeat(5000) }) });
    let size = 0;
    doc.on("update", (update: Uint8Array) => (size += update.length));
    writeText(doc, "n", "x".repeat(5000), `${"x".repeat(5000)}y`);
    expect(size).toBeLessThan(100);
  });
});

it("writes nothing when nothing changed", () => {
  const doc = new Y.Doc();
  writeChanges(doc, { n: note("n") });
  let updates = 0;
  doc.on("update", () => updates++);
  writeChanges(doc, { n: { color: "yellow", text: "" }, gone: { x: 1 }, missing: null });
  expect(updates).toBe(0);
});

it("keeps unknown types and fields, and hides what it can't draw", () => {
  const doc = new Y.Doc();
  const frame = { id: "f", type: "frame", x: 0, y: 0, title: "Later" };
  const locked = { ...note("n"), locked: true };
  importObjects(doc, [frame, locked]);
  doc.getMap("objects").set("broken", new Y.Map([["type", "sticky"]]));
  writeChanges(doc, { n: { x: 3 } });
  expect(readObjects(doc)).toEqual({ n: { ...note("n", { x: 3 }), locked: true } });

  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
  const objects = other.getMap<Y.Map<unknown>>("objects");
  expect(objects.get("f")!.toJSON()).toMatchObject({ type: "frame", x: 0, y: 0, title: "Later" });
  expect(objects.has("broken")).toBe(true);
});

it("draws objects in the same order in every browser", () => {
  const [a, b] = [openBoard(), openBoard()];
  a.edit({ c: note("c", { z: 2 }), b: note("b", { z: 1 }) });
  b.edit({ a: note("a", { z: 2 }) });
  sync(a, b);
  const order = (browser: typeof a) => Object.values(browser.objects).sort(byStackingOrder).map((o) => o.id);
  expect(order(a)).toEqual(["b", "a", "c"]);
  expect(order(b)).toEqual(order(a));
});

describe("importing a browser's old local copy", () => {
  const local = [note("a", { text: "local" }), note("b")];

  it("adds each object once, however often it runs", () => {
    const doc = new Y.Doc();
    expect(importObjects(doc, local)).toBe(2);
    expect(importObjects(doc, local)).toBe(0);
    expect(Object.keys(readObjects(doc))).toEqual(["a", "b"]);
  });

  it("never overwrites a shared object", () => {
    const doc = new Y.Doc();
    writeChanges(doc, { a: note("a", { text: "shared" }) });
    expect(importObjects(doc, local)).toBe(1);
    expect(readObjects(doc).a!.text).toBe("shared");
  });

  it("doesn't bring back imported objects that were deleted since", () => {
    const doc = new Y.Doc();
    importObjects(doc, local);
    writeChanges(doc, { a: null });
    expect(importObjects(doc, local)).toBe(0);
    expect(Object.keys(readObjects(doc))).toEqual(["b"]);
  });

  it("doesn't bring back a deleted object when the browser importing it hears of that later", () => {
    const [a, b] = [openBoard(), openBoard()];
    importObjects(a.doc, local);
    sync(a, b);
    a.edit({ a: null });
    expect(importObjects(b.doc, local)).toBe(0);
    sync(a, b);
    expect(Object.keys(b.objects)).toEqual(["b"]);
    expect(b.objects).toEqual(a.objects);
  });

  it("gives one copy when two tabs import at the same time", () => {
    const [a, b] = [openBoard(), openBoard()];
    importObjects(a.doc, local);
    importObjects(b.doc, local);
    sync(a, b);
    expect(a.objects).toEqual({ a: local[0], b: local[1] });
    expect(b.objects).toEqual(a.objects);
  });
});

it("something new goes above what is on the board, but never above what the server stores", () => {
  const { doc, edit } = openBoard();
  expect(zAbove(topZ(doc))).toBe(1);
  edit({ a: note("a", { z: 7 }), b: note("b", { z: -3 }) });
  expect([zAbove(topZ(doc)), zAbove(topZ(doc), 3)]).toEqual([8, 10]);
  edit({ top: note("top", { z: LIMITS.coordinate }) });
  edit({ next: note("next", { z: zAbove(topZ(doc)) }) });
  expect(readObjects(doc).next!.z).toBe(LIMITS.coordinate);
  expect(isAcceptable(doc, "next")).toBe(true);
  edit({ top: null, next: null });
  expect(topZ(doc)).toBe(7);
});

it("knows the highest z after any mix of edits, deletions, undos and changes from others, like counting anew", () => {
  let seed = 7;
  const roll = (sides: number) => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % 65_536 % sides;
  const people = [openBoard(), openBoard(), openBoard()];
  const counted = (doc: Y.Doc) => Math.max(0, ...Object.values(readObjects(doc)).map(({ z }) => z));
  for (let i = 0; i < 1500; i++) {
    const person = people[roll(3)]!;
    const ids = Object.keys(person.objects);
    const some = ids[roll(ids.length || 1)];
    const kind = roll(8);
    if (kind < 2) person.edit({ [`o${i}`]: note(`o${i}`, { z: roll(4) ? zAbove(topZ(person.doc)) : roll(60) - 30 }) });
    else if (kind === 2 && some) person.edit({ [some]: null });
    else if (kind === 3 && some) person.edit({ [some]: { z: roll(200) - 50 } });
    else if (kind === 4 && some) person.type(some, `${person.text(some)}x`);
    else if (kind === 5) person.history.undo();
    else if (kind === 6) person.history.redo();
    else sync(person, people[roll(3)]!);
    expect(topZ(person.doc)).toBe(counted(person.doc));
  }
  sync(...people);
  sync(...people);
  // The same for everyone, and for someone who starts from the finished document.
  const newcomer = new Y.Doc();
  Y.applyUpdate(newcomer, Y.encodeStateAsUpdate(people[0]!.doc));
  expect(new Set([newcomer, ...people.map(({ doc }) => doc)].map(topZ)).size).toBe(1);
  expect(topZ(newcomer)).toBe(counted(newcomer));
});
