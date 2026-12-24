import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ServerMessage } from "@mirro/board";
import { PresenceBoard } from "../src/live/presence.ts";
import { startApi, type TestApi } from "./helpers.ts";
import { connected, createUser, note, savedRows, setupBoard, type Tab } from "./live-helpers.ts";

let api: TestApi;
let people: Awaited<ReturnType<typeof setupBoard>>;
let boardId: string;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  people = await setupBoard(api);
  boardId = people.boardId;
});

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const names = (tab: Tab) => tab.people.map((person) => person.name).sort();
const seen = (tab: Tab, name: string) => tab.people.find((person) => person.name === name);
const drag = [{ id: "n", x: 5, y: 6 }];

describe("two people", () => {
  it("see each other's cursor, selection and drag, and nothing of it is saved", async () => {
    const [asha, olga] = await Promise.all([connected(api, boardId, people.editor), connected(api, boardId, people.owner)]);
    asha.edit({ n: note("n") });
    await asha.allSaved();
    const rows = await savedRows(api, boardId);
    asha.show({ cursor: { x: 1, y: 2 } });
    asha.show({ selected: ["n"], drag });
    await expect.poll(() => seen(olga, "Asha")).toMatchObject({ color: "#2563eb", cursor: { x: 1, y: 2 }, selected: ["n"], drag });
    // Only what is named changes.
    asha.show({ cursor: null, drag: [] });
    await expect.poll(() => seen(olga, "Asha")).toMatchObject({ cursor: null, selected: ["n"], drag: [] });
    expect(names(asha)).toEqual(["Olga"]);
    expect(olga.objects).toEqual({ n: note("n") });
    expect(await savedRows(api, boardId)).toBe(rows);
    // Other people's email addresses and user IDs are nobody's business here.
    expect(Object.keys(seen(olga, "Asha")!).sort()).toEqual(["color", "cursor", "drag", "id", "name", "selected"]);
  });

  it("appear to a newcomer at once, disappear when they leave, and return without leaving a ghost", async () => {
    const asha = await connected(api, boardId, people.editor);
    asha.show({ cursor: { x: 1, y: 2 }, selected: ["n"] });
    const olga = await connected(api, boardId, people.owner);
    await expect.poll(() => seen(olga, "Asha")).toMatchObject({ cursor: { x: 1, y: 2 }, selected: ["n"] });
    await asha.disconnect();
    await expect.poll(() => names(olga)).toEqual([]);
    await asha.connect(api);
    await expect.poll(() => names(olga)).toEqual(["Asha"]);
    expect(seen(olga, "Asha")).toMatchObject({ cursor: null, selected: [] });
  });
});

describe("permissions", () => {
  it("viewers and commenters show a cursor, but no drags", async () => {
    const [olga, vik, chitra] = await Promise.all(
      [people.owner, people.viewer, people.commenter].map((user) => connected(api, boardId, user)),
    ) as [Tab, Tab, Tab];
    vik.show({ cursor: { x: 1, y: 1 }, drag });
    chitra.show({ cursor: { x: 2, y: 2 }, drag });
    await expect.poll(() => seen(olga, "Vik")).toMatchObject({ cursor: { x: 1, y: 1 }, drag: [] });
    await expect.poll(() => seen(olga, "Chitra")).toMatchObject({ cursor: { x: 2, y: 2 }, drag: [] });
  });

  it("someone who loses the right to edit stops dragging for everyone", async () => {
    const [olga, asha] = await Promise.all([connected(api, boardId, people.owner), connected(api, boardId, people.editor)]);
    asha.show({ cursor: { x: 1, y: 1 }, drag });
    await expect.poll(() => seen(olga, "Asha")?.drag).toEqual(drag);
    await people.setRole(people.editor, "VIEWER");
    await expect.poll(() => seen(olga, "Asha")).toMatchObject({ cursor: { x: 1, y: 1 }, drag: [] });
    asha.show({ cursor: { x: 9, y: 9 }, drag });
    await expect.poll(() => seen(olga, "Asha")).toMatchObject({ cursor: { x: 9, y: 9 }, drag: [] });
  });

  it("someone removed from the board disappears and hears nothing more", async () => {
    const [olga, asha] = await Promise.all([connected(api, boardId, people.owner), connected(api, boardId, people.editor)]);
    await expect.poll(() => [names(olga), names(asha)]).toEqual([["Asha"], ["Olga"]]);
    const removed = api.call("DELETE", `/boards/${boardId}/members/${people.editor.id}`, people.owner.token);
    await removed;
    await expect.poll(() => names(olga)).toEqual([]);
    const heard = asha.peopleMessages;
    olga.show({ cursor: { x: 7, y: 7 } });
    await asha.isClosed(4404);
    await pause(150);
    expect(asha.peopleMessages).toBe(heard);
  });

  it("stays within the board", async () => {
    const other = await setupBoard(api);
    const [here, there] = await Promise.all([connected(api, boardId, people.owner), connected(api, other.boardId, other.owner)]);
    here.show({ cursor: { x: 1, y: 1 } });
    await pause(200);
    expect(there.people).toEqual([]);
  });
});

it("ignores presence that makes no sense, without losing the connection or edits", async () => {
  const [olga, asha] = await Promise.all([connected(api, boardId, people.owner), connected(api, boardId, people.editor)]);
  asha.show({ cursor: { x: 1, y: 1 } });
  await expect.poll(() => seen(olga, "Asha")?.cursor).toEqual({ x: 1, y: 1 });
  for (const bad of [
    { cursor: { x: "1", y: 1 } }, { cursor: { x: 1e10, y: 1 } }, { selected: "n" }, { selected: Array(201).fill("n") },
    { drag: [{ x: 1 }] }, { drag: [{ id: "n", color: "red;" }] }, { drag: Array(101).fill({ id: "n" }) },
  ]) asha.show(bad);
  asha.show({ name: "Olga", color: "red", id: "x" });
  asha.edit({ n: note("n") });
  await asha.allSaved();
  await pause(100);
  expect(seen(olga, "Asha")).toMatchObject({ color: "#2563eb", cursor: { x: 1, y: 1 }, selected: [], drag: [] });
  asha.show({ type: "other" });
  await asha.isClosed(4400);
});

it("six people moving constantly: nobody gets more than about 20 messages a second", async () => {
  const more = await Promise.all(["Eva", "Finn"].map((name) => createUser(api, name)));
  for (const user of more) await people.setRole(user as typeof people.editor, "EDITOR");
  const users = [people.owner, people.editor, people.commenter, people.viewer, ...more];
  const tabs = await Promise.all(users.map((user) => connected(api, boardId, user)));
  const everyone = ["Asha", "Chitra", "Eva", "Finn", "Olga", "Vik"];
  await expect.poll(() => tabs.map((tab) => tab.people.length)).toEqual(tabs.map(() => 5));
  const before = tabs.map((tab) => tab.peopleMessages);
  const start = Date.now();
  for (let i = 1; i <= 200; i++) {
    for (const tab of tabs) tab.show({ cursor: { x: i, y: 0 } });
    await pause(4);
  }
  await expect.poll(() => tabs.every((tab) => tab.people.every((person) => person.cursor?.x === 200))).toBe(true);
  const flushes = (Date.now() - start) / 50 + 2;
  tabs.forEach((tab, i) => {
    expect(tab.peopleMessages - before[i]!).toBeLessThanOrEqual(flushes);
    expect([...names(tab), ["Olga", "Asha", "Chitra", "Vik", "Eva", "Finn"][i]].sort()).toEqual(everyone);
  });
});

it("a slow browser misses updates in between, then gets the full picture", async () => {
  const board = new PresenceBoard();
  const make = (name: string) => {
    const got: ServerMessage[] = [];
    const participant = { name, color: "#000000", behind: false, got, send: (m: ServerMessage) => void got.push(m), isBehind: () => participant.behind };
    board.enter(participant);
    return participant;
  };
  const [slow, asha, ben] = [make("Slow"), make("Asha"), make("Ben")];
  await expect.poll(() => slow.got.length).toBe(1);
  slow.behind = true;
  board.update(asha, { cursor: { x: 1, y: 1 } });
  board.leave(ben);
  await expect.poll(() => asha.got.length).toBe(2);
  await pause(120);
  expect(slow.got).toHaveLength(1);
  slow.behind = false;
  await expect.poll(() => slow.got.length).toBe(2);
  expect(slow.got[1]).toMatchObject({ type: "people", all: true, left: [], here: [{ name: "Asha", cursor: { x: 1, y: 1 } }] });
  expect((slow.got[1] as { here: unknown[] }).here).toHaveLength(1);
});
