import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { startApi, type TestApi } from "../../server/test/helpers.ts";
import { boardInDatabase, setupBoard } from "../../server/test/live-helpers.ts";
import { closeEveryone, openCanvas } from "./live-helpers.ts";

// Edits that couldn't be sent before a tab was closed.

/** Behaves like localStorage: values are properties, methods are not listed. */
const fakeStorage = (setItem?: () => never) =>
  Object.create({
    getItem(key: string) { return (this as Record<string, string>)[key] ?? null; },
    setItem: setItem ?? function (this: Record<string, string>, key: string, value: string) { this[key] = value; },
    removeItem(key: string) { delete (this as Record<string, string>)[key]; },
  }) as Storage;
const left = () => Object.keys(localStorage).filter((key) => key.startsWith("mirro.unsent:"));

let api: TestApi;
let people: Awaited<ReturnType<typeof setupBoard>>;
let boardId: string;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  vi.stubGlobal("localStorage", fakeStorage());
  people = await setupBoard(api);
  boardId = people.boardId;
});
afterEach(() => {
  closeEveryone();
  vi.unstubAllGlobals();
});
const open = (user = people.editor) => openCanvas(api, boardId, user);
/** Edits without a connection, then closes the tab. */
async function editAndClose(edit: (tab: Awaited<ReturnType<typeof open>>) => void, tab?: Awaited<ReturnType<typeof open>>) {
  const mine = tab ?? (await open());
  await mine.goOffline();
  edit(mine);
  await expect.poll(() => mine.status().kept).toBe(true);
  mine.live.close();
}

describe("edits made without a connection, after the tab was closed", () => {
  it("are sent by the next tab, together with what others did meanwhile, and are forgotten once saved", async () => {
    const first = await open();
    const id = first.add();
    first.type(id, "middle");
    await first.allSaved();
    let made = "";
    await editAndClose((tab) => {
      tab.type(id, "middle end");
      made = tab.add("rect", 300);
      tab.type(made, "New");
    }, first);
    const ben = await open(people.owner);
    ben.type(id, "start middle");
    ben.s().edit({ [id]: { color: "pink" } });
    await ben.allSaved();
    expect(left()).toHaveLength(1);

    const next = await open();
    await next.allSaved();
    const stored = await boardInDatabase(api, boardId);
    expect(stored[id]).toMatchObject({ text: "start middle end", color: "pink" });
    expect(stored[made]).toMatchObject({ text: "New" });
    await next.shows(stored);
    await ben.shows(stored);
    expect(left()).toEqual([]);
  });

  it("survive several tabs that never got a connection", async () => {
    let one = "";
    let two = "";
    await editAndClose((tab) => void (one = tab.add()));
    // This one takes over the first one's edits, but is cut off before they are saved.
    const second = await open();
    await second.goOffline();
    two = second.add();
    await expect.poll(() => second.status().kept).toBe(true);
    second.live.close();
    const third = await open();
    await third.allSaved();
    expect(Object.keys(await boardInDatabase(api, boardId)).sort()).toEqual([one, two].sort());
    expect(left()).toEqual([]);
  });

  it("change nothing twice when the first tab is still open", async () => {
    const first = await open();
    await first.goOffline();
    const id = first.add();
    first.type(id, "Once");
    await expect.poll(() => first.status().kept).toBe(true);
    const second = await open();
    await second.allSaved();
    second.type(id, "Once more");
    await second.allSaved();
    await first.goOnline();
    await first.allSaved();
    const stored = await boardInDatabase(api, boardId);
    expect(Object.values(stored).map(({ text }) => text)).toEqual(["Once more"]);
    await first.shows(stored);
    await second.shows(stored);
    expect(left()).toEqual([]);
  });

  it("are explained, not sent, if the person may only look now", async () => {
    await editAndClose((tab) => tab.type(tab.add(), "My words"));
    await people.setRole(people.editor, "VIEWER");
    const next = await open();
    expect(next.status().refusal).toMatchObject({ reason: "readOnly", count: 1, text: "My words" });
    expect(await boardInDatabase(api, boardId)).toEqual({});
    expect(left()).toEqual([]);
  });

  it("are reported if a restore has replaced them in the meantime", async () => {
    const first = await open();
    const id = first.add();
    first.type(id, "Version one");
    await first.allSaved();
    const versionId = randomUUID();
    expect((await api.call("POST", `/boards/${boardId}/versions`, people.owner.token, { id: versionId, name: "One" })).status).toBe(201);
    const later = first.add("sticky", 300);
    await first.allSaved();
    await editAndClose((tab) => tab.type(later, "Words that no version has"), first);
    expect((await api.call("POST", `/boards/${boardId}/versions/${versionId}/restore`, people.owner.token, { restoreId: randomUUID() })).status).toBeLessThan(300);

    const next = await open();
    await next.allSaved();
    expect(Object.keys(await boardInDatabase(api, boardId))).toEqual([id]);
    const [report] = next.live.recovery.state.getState().reports;
    expect(report!.items).toMatchObject([{ object: { id: later, text: "Words that no version has" } }]);
  });

  it("belong to one user and one board, and damaged ones are ignored", async () => {
    await editAndClose((tab) => void tab.add());
    localStorage.setItem(`mirro.unsent:${people.owner.id}:${boardId}:bad`, "{");
    const ben = await open(people.owner);
    expect(ben.status().unsaved).toBe(false);
    expect(await boardInDatabase(api, boardId)).toEqual({});
    expect(left()).toHaveLength(2);
  });

  it("are not promised to be kept when the browser can't store them", async () => {
    vi.stubGlobal("localStorage", fakeStorage(() => { throw new Error("full"); }));
    const tab = await open();
    await tab.goOffline();
    tab.add();
    await new Promise((done) => setTimeout(done, 400));
    expect(tab.status()).toMatchObject({ unsaved: true, kept: false });
    await tab.goOnline();
    await tab.allSaved();
  });
});

it("a removed member's page ends at once, even if the connection's end is held back", async () => {
  const tab = await open(people.commenter);
  tab.network.holdEnd();
  await api.call("DELETE", `/boards/${boardId}/members/${people.commenter.id}`, people.owner.token);
  await expect.poll(() => tab.status().ended).toBe("noAccess");
});
