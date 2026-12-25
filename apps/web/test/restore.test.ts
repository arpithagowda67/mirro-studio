import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startApi, type TestApi } from "../../server/test/helpers.ts";
import { boardInDatabase, openTab, setupBoard } from "../../server/test/live-helpers.ts";
import { findLost, forgetReports, hasReports, hasUnstoredReports, openRecovery, putBack, withOthersEdits } from "../src/canvas/recovery.ts";
import type { CanvasObject } from "../src/canvas/types.ts";
import { closeEveryone, openCanvas, type Person } from "./live-helpers.ts";

// What the browser's own code does when a board is restored, against the real server and database.

/** Behaves like localStorage: values are properties, methods are not listed. */
function fakeStorage() {
  const storage = Object.create({
    getItem: (name: string) => storage[name] ?? null,
    setItem: (name: string, value: string) => void (storage[name] = value),
    removeItem: (name: string) => void delete storage[name],
  });
  return storage;
}

let api: TestApi;
let people: Awaited<ReturnType<typeof setupBoard>>;
let boardId: string;
let asha: Person;
let ben: Person;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  vi.stubGlobal("localStorage", fakeStorage());
  people = await setupBoard(api);
  boardId = people.boardId;
  [asha, ben] = await Promise.all([openCanvas(api, boardId, people.editor), openCanvas(api, boardId, people.owner)]);
});
afterEach(() => {
  closeEveryone();
  vi.unstubAllGlobals();
});
const reports = (person: Person) => person.live.recovery.state.getState().reports;

async function save() {
  const id = randomUUID();
  expect((await api.call("POST", `/boards/${boardId}/versions`, people.editor.token, { id })).status).toBe(201);
  return id;
}
async function restore(id: string) {
  const { status, body } = await api.call("POST", `/boards/${boardId}/versions/${id}/restore`, people.editor.token, { restoreId: randomUUID() });
  expect(status).toBe(200);
  return body.beforeId as string;
}
async function agree() {
  await Promise.all([asha.allSaved(), ben.allSaved()]);
  const stored = await boardInDatabase(api, boardId);
  await Promise.all([asha.shows(stored), ben.shows(stored)]);
  return stored;
}
/**
 * If two people change a field without knowing of each other, Yjs keeps the change of the higher session
 * number, and those are random. This makes Ben lose or win against the restore. Call it before he edits.
 */
function decide(ben: Person, wins: boolean, round = 0) {
  ben.live.document().clientID = wins ? 2 ** 32 - 1 - round : 1 + round;
}
/** A note with "first" on a saved version. Afterwards Asha has deleted its text, and Ben has a note of his own. */
async function changed() {
  const id = asha.add();
  asha.type(id, "first");
  await asha.allSaved();
  const version = await save();
  asha.type(id, "");
  await asha.allSaved();
  const extra = ben.add();
  await agree();
  return { id, version, extra };
}

it("everyone sees the restored board and who did it, and undo starts afresh for all", async () => {
  const { id, version, extra } = await changed();
  expect([asha.s().canUndo, ben.s().canUndo]).toEqual([true, true]);
  const beforeId = await restore(version);
  const board = await agree();
  expect(Object.keys(board)).toEqual([id]);
  for (const person of [asha, ben]) {
    expect(person.status()).toMatchObject({ restored: { id: beforeId, by: "Asha" }, refusal: null });
    expect(reports(person)).toEqual([]);
    expect(person.s()).toMatchObject({ canUndo: false, canRedo: false });
    person.s().undo();
    person.s().redo();
  }
  expect(await agree()).toEqual(board);
  // From here on it works as always.
  asha.type(id, "after");
  await agree();
  asha.s().undo();
  expect((await agree())[id]!.text).toBe("first");
  asha.s().redo();
  expect((await agree())[id]!.text).toBe("after");

  await restore(beforeId);
  expect(Object.keys(await agree()).sort()).toEqual([id, extra].sort());
  ben.live.dismissRestored();
  expect(ben.status().restored).toBeNull();
});

it("someone offline keeps new objects, and is told which of their changes the restore replaced", async () => {
  const { id, version, extra } = await changed();
  await ben.goOffline();
  const mine = ben.add();
  ben.type(mine, "made offline");
  ben.type(extra, "words on a note that the restore removes");
  await restore(version);
  await ben.goOnline();
  const board = await agree();
  expect(Object.keys(board).sort()).toEqual([id, mine].sort());
  expect(board[mine]!.text).toBe("made offline");
  expect(board[id]!.text).toBe("first");
  expect(ben.status()).toMatchObject({
    restored: { by: "Asha" }, refusal: null,
  });
  expect(reports(ben)).toMatchObject([{ by: "Asha", items: [{ object: { id: extra, text: "words on a note that the restore removes" }, lost: ["text"] }] }]);
  expect(ben.s().canUndo).toBe(false);
});

it("for the same field, an offline change either stays or is reported, never lost silently", async () => {
  for (let i = 0; i < 6; i++) {
    closeEveryone();
    [asha, ben] = await Promise.all([openCanvas(api, boardId, people.editor), openCanvas(api, boardId, people.owner)]);
    decide(ben, i % 2 === 0, i);
    const id = asha.add();
    await asha.allSaved();
    const version = await save();
    asha.s().edit({ [id]: { x: 9, y: 9 } });
    await agree();
    await ben.goOffline();
    ben.s().edit({ [id]: { x: 50, y: 50 } });
    await restore(version);
    await ben.goOnline();
    const { x, y } = (await agree())[id]!;
    expect(y).toBe(x);
    const stayed = x === 50;
    expect(stayed).toBe(i % 2 === 0);
    if (stayed) expect(reports(ben)).toEqual([]);
    else {
      expect(reports(ben)).toMatchObject([{ items: [{ object: { id, x: 50, y: 50 }, lost: ["x", "y"] }] }]);
      ben.live.recovery.dismiss(reports(ben)[0]!.id);
    }
    await api.call("DELETE", `/boards/${boardId}/versions/${version}`, people.owner.token);
  }
});

it("changes by others don't count as this user's, and a reconnect without a restore reports nothing", async () => {
  const { id, version } = await changed();
  asha.s().edit({ [id]: { x: 30, y: 30 } });
  await agree();
  await ben.goOffline();
  ben.s().edit({ [id]: { color: "pink" } });
  await restore(version);
  await ben.goOnline();
  expect((await agree())[id]).toMatchObject({ x: 0, text: "first" });
  // Whatever became of the colour, the position was Asha's.
  const stayed = (await agree())[id]!.color === "pink";
  expect(reports(ben).flatMap(({ items }) => items.map(({ lost }) => lost))).toEqual(stayed ? [] : [["color"]]);
  const count = reports(ben).length;

  ben.live.dismissRestored();
  await ben.goOffline();
  ben.add();
  await ben.goOnline();
  await agree();
  expect(ben.status()).toMatchObject({ restored: null });
  expect(reports(ben)).toHaveLength(count);
});

it("typing and dragging go on through a restore, and what is typed isn't lost", async () => {
  const { id, version } = await changed();
  ben.s().startEdit(id);
  ben.s().preview({ [id]: { text: "typing" } });
  await ben.allSaved();
  asha.s().begin();
  await restore(version);
  await expect.poll(() => ben.text(id)).toBe("first");
  expect(ben.s().editingId).toBe(id);
  ben.s().preview({ [id]: { text: "first and more" } });
  ben.s().finishEdit();
  asha.s().commit();
  expect((await agree())[id]!.text).toBe("first and more");
  ben.s().undo();
  expect((await agree())[id]!.text).toBe("first");
});

it("a connection that breaks during the restore ends up with the same board, told once", async () => {
  const { version } = await changed();
  const restoring = restore(version);
  ben.network.cut();
  await restoring;
  await ben.goOnline();
  await agree();
  expect(ben.status().restored?.by).toBe("Asha");
  ben.live.dismissRestored();
  await ben.goOffline();
  await ben.goOnline();
  await agree();
  expect(ben.status().restored).toBeNull();
  // Opening the page afresh is no news either.
  closeEveryone();
  const again = await openCanvas(api, boardId, people.owner);
  expect(again.status().restored).toBeNull();
});

describe("changes that a restore has replaced", () => {
  /** Ben changes a note offline that a restore then removes. Returns the note. */
  async function loseOffline(version: string, change: (id: string) => void) {
    const id = ben.add();
    await agree();
    await ben.goOffline();
    change(id);
    await restore(version);
    await ben.goOnline();
    await agree();
    expect(ben.s().objects[id]).toBeUndefined();
    return id;
  }

  it("several restores in a row each add a report, and none goes away by itself", async () => {
    const version = await save();
    const texts = ["an hour of notes", "another hour", "and one more"];
    for (const text of texts) await loseOffline(version, (id) => ben.type(id, text));
    // More restores, while he is here and while he is away, with nothing of his in them.
    asha.add();
    await agree();
    await restore(version);
    await ben.goOffline();
    asha.add();
    await asha.allSaved();
    await restore(version);
    await ben.goOnline();
    await agree();
    ben.live.dismissRestored();
    expect(reports(ben).map(({ items }) => items[0]!.object.text)).toEqual(texts);
    // Asha is told nothing of it.
    expect(reports(asha)).toEqual([]);

    ben.live.recovery.dismiss(reports(ben)[1]!.id);
    expect(reports(ben).map(({ items }) => items[0]!.object.text)).toEqual([texts[0], texts[2]]);
  });

  it("are still there after leaving the page before they were noticed, coming back, and reloading", async () => {
    const version = await save();
    const id = ben.add();
    await agree();
    await ben.goOffline();
    ben.type(id, "left the page");
    await restore(version);
    // The canvas is gone. Only the connection goes on in the background.
    ben.leavePage();
    await ben.goOnline();
    await ben.allSaved();
    await expect.poll(() => reports(ben)).toHaveLength(1);
    ben.live.close();
    // A new page has only what is stored in the browser.
    for (let i = 0; i < 2; i++) {
      const again = await openCanvas(api, boardId, people.owner);
      expect(reports(again)).toMatchObject([{ items: [{ object: { id, text: "left the page" } }] }]);
      again.live.close();
    }
    // Someone else in the same browser doesn't see them, nor does another board.
    expect(openRecovery(people.editor.id, boardId).state.getState().reports).toEqual([]);
    expect(openRecovery(people.owner.id, randomUUID()).state.getState().reports).toEqual([]);
  });

  it("text, position, size, colour and order come back only when asked, as one undo step", async () => {
    const version = await save();
    const wanted = { text: "mine", x: 70, y: 80, w: 150, h: 160, color: "pink", z: 9 } as const;
    const id = await loseOffline(version, (note) => ben.s().edit({ [note]: wanted }));
    const [report] = reports(ben);
    expect(report!.items).toEqual([{ object: { id, type: "sticky", ...wanted }, lost: ["text", "x", "y", "w", "h", "color", "z"] }]);
    // Nothing has happened by itself, not for anyone and not later.
    expect(await agree()).toEqual({});

    ben.s().edit(putBack(report!.items[0]!, ben.s().objects)!);
    ben.live.recovery.markDone(report!.id, id);
    const [back] = Object.values(await agree());
    // As a new object, because the restore's deletion of the old one counts.
    expect(back).toEqual({ ...wanted, type: "sticky", id: back!.id, z: 1 });
    expect(back!.id).not.toBe(id);
    expect(reports(ben)[0]!.items[0]!.done).toBe(true);
    ben.s().undo();
    expect(await agree()).toEqual({});
  });

  it("on an object that is still there, only the lost fields come back and later work stays", async () => {
    decide(ben, false);
    const id = asha.add();
    await asha.allSaved();
    const version = await save();
    asha.s().edit({ [id]: { x: 9, y: 9, color: "blue" } });
    await agree();
    await ben.goOffline();
    ben.s().edit({ [id]: { x: 50, y: 60, color: "pink" } });
    await restore(version);
    await ben.goOnline();
    expect((await agree())[id]).toMatchObject({ x: 0, y: 0, color: "yellow" });
    const item = reports(ben)[0]!.items[0]!;
    expect(item).toMatchObject({ object: { id }, lost: ["x", "y", "color"] });
    asha.type(id, "written since");
    await agree();
    ben.s().edit(putBack(item, ben.s().objects)!);
    expect((await agree())[id]).toMatchObject({ x: 50, y: 60, color: "pink", text: "written since" });
    ben.s().undo();
    expect((await agree())[id]).toMatchObject({ x: 0, y: 0, color: "yellow", text: "written since" });
  });

  it("someone who may only view by now can still read them", async () => {
    const version = await save();
    await agree();
    const id = asha.add();
    await agree();
    await asha.goOffline();
    asha.type(id, "Asha's words");
    const { status } = await api.call("POST", `/boards/${boardId}/versions/${version}/restore`, people.owner.token, { restoreId: randomUUID() });
    expect(status).toBe(200);
    await asha.goOnline();
    await asha.allSaved();
    await people.setRole(people.editor, "VIEWER").catch(() => {});
    await api.db.boardMember.updateMany({ where: { boardId, userId: people.editor.id }, data: { role: "VIEWER" } });
    asha.live.close();
    const again = await openCanvas(api, boardId, people.editor);
    expect(again.s().readOnly).toBe(true);
    expect(reports(again)[0]!.items[0]!.object.text).toBe("Asha's words");
  });

  it("if the browser can't store them, they stay in the tab, the user is told, and they are stored once possible", async () => {
    const full = { setItem: () => { throw new Error("QuotaExceededError"); }, getItem: () => null, removeItem: () => {} };
    vi.stubGlobal("localStorage", full);
    const version = await save();
    await loseOffline(version, (id) => ben.type(id, "nowhere else"));
    expect(ben.live.recovery.state.getState()).toMatchObject({ onlyHere: true, reports: [{ items: [{ object: { text: "nowhere else" } }] }] });
    expect(hasUnstoredReports()).toBe(true);
    // Leaving the page and coming back in the same tab.
    ben.live.close();
    ben = await openCanvas(api, boardId, people.owner);
    expect(reports(ben)).toHaveLength(1);

    vi.stubGlobal("localStorage", fakeStorage());
    await loseOffline(version, (id) => ben.type(id, "second"));
    expect(hasUnstoredReports()).toBe(false);
    expect(ben.live.recovery.state.getState().onlyHere).toBe(false);
    expect(openRecovery(people.owner.id, boardId).state.getState().reports.map(({ items }) => items[0]!.object.text)).toEqual(["nowhere else", "second"]);
  });

  it("damaged entries are skipped and left alone, and deleting the board removes only its own", () => {
    const own = openRecovery("u", "b");
    const other = openRecovery("u", "c");
    const item = { object: { id: "n", type: "sticky", x: 0, y: 0, w: 1, h: 1, z: 1, text: "t", color: "pink" } as CanvasObject, lost: ["text" as const] };
    const restored = { id: "r", by: null, to: new Date().toISOString() };
    own.add(restored, [item]);
    other.add(restored, [item]);
    for (const [i, bad] of ["{", "null", "{}", JSON.stringify({ ...own.state.getState().reports[0], items: [{}] })].entries()) localStorage.setItem(`mirro.recovery:u:b:bad${i}`, bad);
    expect(openRecovery("u", "b").state.getState().reports).toHaveLength(1);
    expect(Object.keys(localStorage)).toHaveLength(6);
    forgetReports("u", "b");
    expect([hasReports("u", "b"), hasReports("u", "c")]).toEqual([false, true]);
    expect(Object.keys(localStorage)).toHaveLength(1);
  });

  it("what is lost is worked out per field, and others' edits never count", () => {
    const o: CanvasObject = { id: "n", type: "sticky", x: 0, y: 0, w: 1, h: 1, z: 1, text: "a", color: "pink" };
    const mine = { ...o, x: 5, color: "blue" as const };
    expect(findLost(["n"], { n: o }, { n: mine }, { n: { ...o, color: "blue" } })).toEqual([{ object: mine, lost: ["x"] }]);
    expect(findLost(["n"], { n: o }, { n: mine }, { n: mine })).toEqual([]);
    // Deleted here, but the restore has it again.
    const deleted = findLost(["n"], { n: o }, {}, { n: o });
    expect(deleted).toEqual([{ object: o, lost: "deleted" }]);
    expect(putBack(deleted[0]!, { n: o })).toEqual({ n: null });
    expect(putBack(deleted[0]!, {})).toBeNull();
    // Someone changes the text while the move isn't saved yet.
    const before = withOthersEdits({ n: o }, { n: mine }, { n: { ...mine, text: "theirs" } });
    expect(before).toEqual({ n: { ...o, text: "theirs" } });
    expect(findLost(["n"], before, { n: { ...mine, text: "theirs" } }, { n: o })).toEqual([{ object: { ...mine, text: "theirs" }, lost: ["x", "color"] }]);
    expect(putBack({ object: mine, lost: ["x"] }, { n: o })).toEqual({ n: { x: 5, y: 0 } });
  });
});

it("an old tab and new ones together: the old one's undo is stopped, nobody's work is lost, and all agree", async () => {
  const id = asha.add();
  asha.type(id, "hello");
  await agree();
  const old = openTab(boardId, people.owner.token, false);
  await old.connect(api);
  const version = await save();
  old.type(id, "");
  await old.allSaved();
  await agree();
  await restore(version);
  // It had already made this when the news came.
  old.edit({ late: { id: "late", type: "sticky", x: 1, y: 1, w: 9, h: 9, z: 1, text: "just in time", color: "pink" } });
  await old.isClosed(4409);
  expect(old.role).toBe("VIEWER");
  // It drops its copy and its undo history then, and joins with nothing.
  const reloaded = openTab(boardId, people.owner.token, false);
  await reloaded.connect(api);
  const board = await agree();
  await reloaded.shows(board);
  expect([board[id]!.text, board.late!.text]).toEqual(["hello", "just in time"]);
  for (let i = 0; i < 3; i++) reloaded.history.undo();
  expect((await agree())[id]!.text).toBe("hello");
  reloaded.type(id, "hello again");
  await reloaded.allSaved();
  expect((await agree())[id]!.text).toBe("hello again");
  reloaded.history.undo();
  await reloaded.allSaved();
  reloaded.history.redo();
  await reloaded.allSaved();
  expect((await agree())[id]!.text).toBe("hello again");
  expect(reloaded.closedWith).toBeUndefined();
  await reloaded.disconnect();
});
