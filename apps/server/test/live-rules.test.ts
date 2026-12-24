import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startApi, type TestApi } from "./helpers.ts";
import { boardInDatabase, connected, note, setupBoard, type Tab } from "./live-helpers.ts";

// The Delete and Undo rules of packages/board, checked through the real server and database.

let api: TestApi;
let boardId: string;
let people: Awaited<ReturnType<typeof setupBoard>>;
let asha: Tab;
let ben: Tab;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  people = await setupBoard(api);
  boardId = people.boardId;
  [asha, ben] = await Promise.all([connected(api, boardId, people.editor), connected(api, boardId, people.owner)]);
  asha.edit({ n: note("n") });
  await ben.shows({ n: note("n") });
});

/** Waits until both have everything, and checks that both, the database and a newcomer agree. */
async function everyoneSees(objects: Record<string, unknown>) {
  await Promise.all([asha.allSaved(), ben.allSaved()]);
  await Promise.all([asha.shows(objects), ben.shows(objects)]);
  expect(await boardInDatabase(api, boardId)).toEqual(objects);
  const newcomer = await connected(api, boardId, people.viewer);
  await newcomer.shows(objects);
}

describe("Delete always wins", () => {
  it("over an edit made offline that arrives later", async () => {
    await ben.disconnect();
    ben.type("n", "Ben's idea");
    ben.edit({ n: { color: "pink" }, other: note("other") });
    asha.edit({ n: null });
    await asha.allSaved();
    await ben.connect(api);
    await everyoneSees({ other: note("other") });
  });

  it("when the deletion itself was made offline and arrives after the edit", async () => {
    await asha.disconnect();
    asha.edit({ n: null });
    ben.type("n", "Ben's idea");
    await ben.allSaved();
    await asha.connect(api);
    await everyoneSees({});
  });

  it("over edits at the same moment, by several people", async () => {
    asha.edit({ n: null });
    ben.type("n", "B");
    ben.type("n", "Be");
    ben.history.undo();
    ben.history.redo();
    await everyoneSees({});
  });

  it("over an undo and redo of the creation at the same moment", async () => {
    ben.edit({ n: null });
    asha.history.undo();
    asha.history.redo();
    await everyoneSees({});
  });

  it("also after the server has forgotten the board and loaded it again", async () => {
    await ben.disconnect();
    ben.type("n", "Ben's idea");
    asha.edit({ n: null });
    await asha.allSaved();
    await asha.disconnect();
    await ben.connect(api);
    await ben.allSaved();
    await asha.connect(api);
    await everyoneSees({});
  });

  it("two deletions have to be undone twice, and that brings back late typing too", async () => {
    await ben.disconnect();
    ben.type("n", "Ben's idea");
    ben.edit({ n: null });
    asha.edit({ n: null });
    await asha.allSaved();
    await ben.connect(api);
    await everyoneSees({});
    asha.history.undo();
    await everyoneSees({});
    ben.history.undo();
    await everyoneSees({ n: note("n", { text: "Ben's idea" }) });
  });
});

describe("Undo never destroys someone else's work", () => {
  it("removes a note nobody else touched, and redo brings it back", async () => {
    asha.history.undo();
    await everyoneSees({});
    asha.history.redo();
    await everyoneSees({ n: note("n") });
  });

  it("keeps a note whose new text has arrived", async () => {
    ben.type("n", "Ben's idea");
    await asha.shows({ n: note("n", { text: "Ben's idea" }) });
    expect(asha.history.undo().kept).toEqual(["n"]);
    await everyoneSees({ n: note("n", { text: "Ben's idea" }) });
  });

  it("brings the note back when typing arrives after the undo", async () => {
    await ben.disconnect();
    ben.type("n", "Ben's idea");
    asha.history.undo();
    await asha.allSaved();
    expect(asha.objects).toEqual({});
    await ben.connect(api);
    await everyoneSees({ n: note("n", { text: "Ben's idea" }) });
  });

  it("the same when the undo was made offline, and with redo and undo afterwards", async () => {
    await asha.disconnect();
    asha.history.undo();
    ben.type("n", "Ben's idea");
    await ben.allSaved();
    await asha.connect(api);
    const kept = { n: note("n", { text: "Ben's idea" }) };
    await everyoneSees(kept);
    asha.history.redo();
    asha.history.undo();
    await everyoneSees(kept);
  });

  it("only takes back your own letters and fields", async () => {
    asha.type("n", "Asha");
    asha.edit({ n: { color: "pink" } });
    await ben.shows(asha.objects);
    ben.type("n", "Asha and Ben");
    ben.edit({ n: { color: "green" } });
    await asha.shows(ben.objects);
    expect(asha.history.undo().status).toBe("replaced");
    asha.history.undo();
    await everyoneSees({ n: note("n", { text: " and Ben", color: "green" }) });
  });
});

it("random work with lost connections: deletions hold, no words are lost, all copies agree", { timeout: 30_000 }, async () => {
  let seed = 7;
  const pick = (max: number) => Math.floor(((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * max);
  const tabs = [asha, ben, await connected(api, boardId, people.editor)];
  const online = tabs.map(() => true);
  const words = new Map<string, string>();
  const deleted = new Set<string>();
  for (let step = 0; step < 250; step++) {
    const who = pick(tabs.length);
    const tab = tabs[who]!;
    const ids = Object.keys(tab.objects).sort();
    const id = ids[pick(ids.length)];
    const action = pick(12);
    if (action <= 2 || !id) tab.edit({ [`s${step}`]: note(`s${step}`) });
    else if (action <= 6) {
      tab.type(id, `${tab.text(id)}<${step}>`);
      words.set(`<${step}>`, id);
      // Close this step, so that a later undo is always about creating a note, never about these words.
      tab.edit({ [`t${step}`]: note(`t${step}`) });
    } else if (action === 7) {
      tab.edit({ [id]: null });
      deleted.add(id);
      tab.edit({ [`t${step}`]: note(`t${step}`) });
    } else if (action === 8) tab.edit({ [id]: { x: step, y: step } }), tab.history.undo();
    else if (action === 9 && online[who]) {
      online[who] = false;
      await tab.disconnect();
    } else if (!online[who]) {
      online[who] = true;
      await tab.connect(api);
    } else await new Promise((done) => setTimeout(done, 3));
  }
  for (const [who, tab] of tabs.entries()) if (!online[who]) await tab.connect(api);
  await Promise.all(tabs.map((tab) => tab.allSaved()));
  const stored = await boardInDatabase(api, boardId);
  await Promise.all(tabs.map((tab) => tab.shows(stored)));
  expect(deleted.size).toBeGreaterThan(5);
  for (const id of deleted) expect(stored, `${id} came back`).not.toHaveProperty(id);
  for (const [word, id] of words) if (!deleted.has(id)) expect(stored[id]?.text, `${word} in ${id}`).toContain(word);
});
