import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { startApi, type TestApi } from "../../server/test/helpers.ts";
import { boardInDatabase, change, connected, savedRows, setupBoard } from "../../server/test/live-helpers.ts";
import { createLiveBoard } from "../src/canvas/live.ts";
import { closeEveryone, openCanvas, type Person } from "./live-helpers.ts";

// The browser's own code (store, connection, shared document) against the real server and database.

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
  people = await setupBoard(api);
  boardId = people.boardId;
  [asha, ben] = await Promise.all([openCanvas(api, boardId, people.editor), openCanvas(api, boardId, people.owner)]);
});
afterEach(closeEveryone);

/** Waits until everyone given and the database show the same, and returns it. */
async function agree(...everyone: Person[]) {
  await Promise.all(everyone.map((person) => person.allSaved()));
  const stored = await boardInDatabase(api, boardId);
  await Promise.all(everyone.map((person) => person.shows(stored)));
  return stored;
}

/** Puts a change into the document behind the app's back, like a fault in the program would. */
function corrupt(person: Person, make: (objects: Y.Map<Y.Map<unknown>>) => void) {
  const doc = person.live.document();
  doc.transact(() => make(doc.getMap("objects")));
}

describe("two browsers", () => {
  it("show each other's notes, typing, moves, colours and deletions", async () => {
    const id = asha.add();
    asha.type(id, "Plan");
    await expect.poll(() => ben.text(id)).toBe("Plan");
    ben.s().select([id]);
    ben.s().moveSelected(30, 0, false);
    ben.s().setColor("pink");
    await expect.poll(() => asha.s().objects[id]).toMatchObject({ x: 30, color: "pink", text: "Plan" });
    const arrow = ben.add("connector");
    asha.remove(id);
    expect(Object.keys(await agree(asha, ben))).toEqual([arrow]);
  });

  it("merge typing in the same note at the same time", async () => {
    const id = asha.add();
    asha.type(id, "middle");
    await expect.poll(() => ben.text(id)).toBe("middle");
    asha.type(id, "start middle");
    ben.type(id, "middle end");
    expect((await agree(asha, ben))[id]!.text).toBe("start middle end");
  });

  it("show a newcomer everything, and let the same person use two tabs", async () => {
    const id = asha.add();
    ben.add("rect");
    await agree(asha, ben);
    const second = await openCanvas(api, boardId, people.editor);
    second.type(id, "from my other tab");
    await expect.poll(() => asha.text(id)).toBe("from my other tab");
    // Each tab undoes only its own work.
    asha.s().undo();
    expect(asha.s().hint).toMatch(/Kept/);
    expect((await agree(asha, ben, second))[id]!.text).toBe("from my other tab");
  });
});

it("six people edit at the same time and end up with the same board", { timeout: 40_000 }, async () => {
  await Promise.all([people.commenter, people.viewer, people.outsider].map((user) => people.setRole(user, "EDITOR")));
  const others = await Promise.all(
    [people.commenter, people.viewer, people.outsider, people.editor].map((user) => openCanvas(api, boardId, user)),
  );
  const everyone = [asha, ben, ...others];
  const shared = asha.add();
  await Promise.all(everyone.map((person) => expect.poll(() => person.text(shared)).toBe("")));
  const removed: string[] = [];
  await Promise.all(
    everyone.map(async (person, who) => {
      for (let i = 0; i < 15; i++) {
        person.type(shared, `${person.text(shared)}<${who}:${i}>`);
        const id = person.add("sticky", i);
        person.type(id, `${who}:${i}`);
        if (i % 5 === 1) person.s().undo();
        if (i % 5 === 1) person.s().redo();
        if (i % 5 === 2) removed.push(id), person.remove(id);
        // One of them keeps losing the connection.
        if (who === 5 && i % 5 === 3) await person.goOffline();
        if (who === 5 && i % 5 === 4) await person.goOnline();
        await new Promise((done) => setTimeout(done, 5));
      }
    }),
  );
  const board = await agree(...everyone);
  expect(Object.keys(board)).toHaveLength(1 + 6 * 15 - removed.length);
  for (const id of removed) expect(board).not.toHaveProperty(id);
  for (const who of everyone.keys()) for (let i = 0; i < 15; i++) expect(board[shared]!.text).toContain(`<${who}:${i}>`);
});

describe("losing the connection", () => {
  it("keeps edits made while away, and exchanges both sides' work on return", async () => {
    const id = asha.add();
    asha.type(id, "plan");
    await expect.poll(() => ben.text(id)).toBe("plan");
    await asha.goOffline();
    asha.type(id, "my plan");
    const mine = asha.add("rect");
    expect(asha.status()).toMatchObject({ unsaved: true, editable: true });
    ben.type(id, "plan B");
    const theirs = ben.add("ellipse");
    await ben.allSaved();
    expect(asha.s().objects).not.toHaveProperty(theirs);
    await asha.goOnline();
    const board = await agree(asha, ben);
    expect(Object.keys(board).sort()).toEqual([id, mine, theirs].sort());
    expect(board[id]!.text).toBe("my plan B");
    // Undo still works across the interruption.
    asha.s().undo();
    expect(await agree(asha, ben)).not.toHaveProperty(mine);
  });

  it("sends again what was on its way, and stores it once", async () => {
    asha.add();
    // The edit is written to a network that is already dead.
    asha.network.cut();
    const second = asha.add();
    await asha.goOnline();
    const board = await agree(asha, ben);
    expect(Object.keys(board)).toHaveLength(2);
    const rows = await savedRows(api, boardId);
    await asha.goOffline();
    await asha.goOnline();
    await asha.allSaved();
    expect(await savedRows(api, boardId)).toBe(rows);
    expect(board).toHaveProperty(second);
  });

  it("notices a connection that has gone silent", async () => {
    const person = await openCanvas(api, boardId, people.editor, { silenceMs: 300 });
    person.network.goSilent(true);
    const id = person.add();
    await expect.poll(() => person.status().connected).toBe(false);
    person.network.goSilent(false);
    await person.allSaved();
    await expect.poll(() => ben.s().objects).toHaveProperty(id);
  });

  it("survives a server restart, with edits made in between", async () => {
    const first = await startApi();
    const person = await openCanvas(first, boardId, people.editor);
    const before = person.add();
    await person.allSaved();
    await first.stop();
    await expect.poll(() => person.status().connected).toBe(false);
    const during = person.add();
    const second = await startApi();
    try {
      await person.goOnline(second);
      await person.allSaved();
      expect(Object.keys(await boardInDatabase(api, boardId)).sort()).toEqual([before, during].sort());
      expect(person.status().refusal).toBeNull();
    } finally {
      closeEveryone();
      await second.stop();
    }
  });
});

describe("changes of permission", () => {
  it.each(["viewer", "commenter"] as const)("a %s sees everything and can change nothing", async (who) => {
    const id = asha.add();
    await asha.allSaved();
    const reader = await openCanvas(api, boardId, people[who]);
    expect(reader.s()).toMatchObject({ readOnly: true, tool: "hand" });
    reader.add();
    reader.type(id, "graffiti");
    reader.remove(id);
    reader.s().undo();
    expect(reader.status().unsaved).toBe(false);
    asha.type(id, "still mine");
    await expect.poll(() => reader.text(id)).toBe("still mine");
    expect(reader.network.connections).toBe(1);
  });

  it("editor to viewer and back, without reconnecting", async () => {
    const id = asha.add();
    await asha.allSaved();
    asha.s().begin();
    asha.s().preview({ [id]: { x: 50, y: 0 } });
    await people.setRole(people.editor, "VIEWER");
    await expect.poll(() => asha.s().readOnly).toBe(true);
    // The drag is dropped, not saved.
    expect(asha.s().objects[id]!.x).toBe(0);
    await people.setRole(people.editor, "EDITOR");
    await expect.poll(() => asha.s().readOnly).toBe(false);
    asha.type(id, "back");
    expect((await agree(asha, ben))[id]).toMatchObject({ text: "back", x: 0 });
    expect(asha.network.connections).toBe(1);
  });

  it("loses the right to edit while away: explains it, keeps the text for the user, sends nothing", async () => {
    const id = asha.add();
    asha.type(id, "saved");
    await agree(asha, ben);
    await asha.goOffline();
    asha.type(id, "saved, and then some");
    asha.add();
    await people.setRole(people.editor, "VIEWER");
    const rows = await savedRows(api, boardId);
    asha.network.restore();
    await expect.poll(() => asha.status().refusal).toEqual({ reason: "readOnly", count: 2, text: "saved, and then some" });
    await asha.allSaved();
    expect(asha.s()).toMatchObject({ readOnly: true, canUndo: false });
    expect(asha.text(id)).toBe("saved");
    expect(Object.keys(asha.s().objects)).toEqual([id]);
    expect(await savedRows(api, boardId)).toBe(rows);
  });

  it("the server refuses an edit that is faster than the news of the new role", async () => {
    const id = asha.add();
    await asha.allSaved();
    // Changed behind the server's back, so nobody is told.
    await api.db.boardMember.updateMany({ where: { userId: people.editor.id }, data: { role: "VIEWER" } });
    asha.type(id, "too late");
    await expect.poll(() => asha.status().refusal).toEqual({ reason: "readOnly", count: 1, text: "too late" });
    await expect.poll(() => asha.text(id)).toBe("");
    expect(asha.s().readOnly).toBe(true);
    expect(asha.network.connections).toBe(2);
  });

  it("is removed from the board: stops, and does not keep trying", async () => {
    asha.add();
    await asha.allSaved();
    await api.call("DELETE", `/boards/${boardId}/members/${people.editor.id}`, people.owner.token);
    await expect.poll(() => asha.status().ended).toBe("noAccess");
    expect(asha.s().readOnly).toBe(true);
    await new Promise((done) => setTimeout(done, 500));
    expect(asha.network.connections).toBe(1);
  });

  it("is signed out elsewhere: tries once more, then stops and still has the unsaved text", async () => {
    const id = asha.add();
    await asha.allSaved();
    await asha.goOffline();
    asha.type(id, "not saved");
    const change = { currentPassword: "correct horse", newPassword: "battery staple" };
    await api.call("POST", "/me/password", people.editor.token, change);
    asha.network.restore();
    await expect.poll(() => asha.status().ended).toBe("signedOut");
    expect(asha.live.unsavedText()).toBe("not saved");
    expect(asha.network.connections).toBe(3);
  });

  it("never joins with someone else's sign-in", async () => {
    // Before going offline, or trying again could begin just before this, rightly with asha's own sign-in.
    asha.token.value = null;
    await asha.goOffline();
    asha.network.restore();
    await expect.poll(() => asha.status().ended).toBe("signedOut");
    expect(asha.network.connections).toBe(1);
  });
});

describe("edits the server refuses", () => {
  it.each<[string, (objects: Y.Map<Y.Map<unknown>>, id: string) => void]>([
    ["nonsense", (objects, id) => objects.get(id)!.set("x", "left")],
    ["erasing an object", (objects, id) => objects.delete(id)],
    ["taking back someone else's deletion", (objects) => {
      for (const object of objects.values()) for (const key of object.keys()) if (key.startsWith("deletedBy:")) object.delete(key);
    }],
  ])("%s: drops it once, reloads, and goes on working", async (_what, make) => {
    const id = asha.add();
    asha.type(id, "good");
    const gone = ben.add();
    await expect.poll(() => asha.s().objects).toHaveProperty(gone);
    ben.remove(gone);
    const before = await agree(asha, ben);

    corrupt(asha, (objects) => make(objects, id));
    await expect.poll(() => asha.status().refusal).toMatchObject({ reason: "invalid" });
    expect(await agree(asha, ben)).toEqual(before);
    expect(asha.network.connections).toBe(2);
    await asha.goOffline();
    await asha.goOnline();
    // Nothing bad is left to be sent again.
    asha.type(id, "good again");
    expect((await agree(asha, ben))[id]!.text).toBe("good again");
    expect(asha.network.connections).toBe(3);
    expect(asha.s().readOnly).toBe(false);
  });

  it("the refusal of one person's edit doesn't disturb the other", async () => {
    const id = ben.add();
    await expect.poll(() => asha.s().objects).toHaveProperty(id);
    corrupt(asha, (objects) => objects.get(id)!.set("color", "no such colour"));
    for (let i = 0; i < 10; i++) ben.type(id, `${ben.text(id)}${i}`);
    await expect.poll(() => asha.status().refusal).not.toBeNull();
    expect((await agree(asha, ben))[id]).toMatchObject({ text: "0123456789", color: "yellow" });
    expect(ben.network.connections).toBe(1);
    expect(ben.status().refusal).toBeNull();
  });

  it("gives up when the server refuses even to let it in", async () => {
    // A board ID the server can't read makes every join a bad message.
    const broken = createLiveBoard({
      userId: "x", boardId: "nonsense", url: ben.network.url, getToken: () => people.editor.token, retryMs: { first: 10, longest: 20 },
    });
    await expect.poll(() => broken.state.getState().ended).toBe("broken");
    broken.close();
  });
});

describe("Undo and Delete between browsers", () => {
  it("undo never takes away work that hasn't arrived yet", async () => {
    const id = asha.add();
    await expect.poll(() => ben.s().objects).toHaveProperty(id);
    await ben.goOffline();
    ben.type(id, "Ben's idea");
    asha.s().undo();
    await asha.allSaved();
    expect(asha.s().objects).toEqual({});
    await ben.goOnline();
    expect((await agree(asha, ben))[id]!.text).toBe("Ben's idea");
  });

  it("a deletion wins over edits made offline, and only its author can undo it", async () => {
    const id = asha.add();
    asha.type(id, "ours");
    await agree(asha, ben);
    await ben.goOffline();
    ben.type(id, "ours, by Ben");
    asha.remove(id);
    await asha.allSaved();
    await ben.goOnline();
    expect(await agree(asha, ben)).toEqual({});
    for (let i = 0; i < 5; i++) ben.s().undo();
    expect(await agree(asha, ben)).toEqual({});
    asha.s().undo();
    expect((await agree(asha, ben))[id]).toBeDefined();
  });

  it("both delete at once: gone until both have undone it", async () => {
    const id = asha.add();
    await expect.poll(() => ben.s().objects).toHaveProperty(id);
    asha.remove(id);
    ben.remove(id);
    await agree(asha, ben);
    asha.s().undo();
    expect(await agree(asha, ben)).toEqual({});
    ben.s().undo();
    expect(await agree(asha, ben)).toHaveProperty(id);
  });

  it("deleting a note while the other is typing in it ends that edit", async () => {
    const id = asha.add();
    await expect.poll(() => ben.s().objects).toHaveProperty(id);
    ben.s().startEdit(id);
    ben.s().preview({ [id]: { text: "typing" } });
    asha.remove(id);
    await expect.poll(() => ben.s().editingId).toBeNull();
    ben.s().preview({ [id]: { text: "typing more" } });
    expect(await agree(asha, ben)).toEqual({});
  });

  it("a program that forges a deletion's removal gets nowhere, and nobody here notices", async () => {
    const id = asha.add();
    asha.remove(id);
    await agree(asha, ben);
    const mallory = await connected(api, boardId, people.owner);
    await expect.poll(() => mallory.doc.getMap("objects").has(id)).toBe(true);
    mallory.send(change(mallory, (doc) => {
      const object = doc.getMap<Y.Map<unknown>>("objects").get(id)!;
      for (const key of [...object.keys()]) if (key.startsWith("deletedBy:")) object.delete(key);
    }));
    await mallory.isClosed(4410);
    expect(await agree(asha, ben)).toEqual({});
  });
});
