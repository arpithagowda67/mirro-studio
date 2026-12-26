import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import * as Y from "yjs";
import { CLOSE, writeChanges } from "@mirro/board";
import { startApi, testUrl, type TestApi } from "../../server/test/helpers.ts";
import {
  boardInDatabase, change, connected, createUser, note, savedRows, setupBoard,
} from "../../server/test/live-helpers.ts";
import { withPreview } from "../src/canvas/presence.ts";
import { closeEveryone, openCanvas, type Person } from "./live-helpers.ts";

// Six different people on one board: the browser's own code against the real server and database.

let api: TestApi;
let people: Awaited<ReturnType<typeof setupBoard>>;
let boardId: string;
let users: Awaited<ReturnType<typeof createUser>>[];
let six: Person[];
beforeAll(async () => {
  api = await startApi(testUrl, undefined, undefined, { ENABLE_EVAL_API: "true" });
});
afterAll(() => api.stop());
beforeEach(async () => {
  people = await setupBoard(api);
  boardId = people.boardId;
  const more = await Promise.all(["Eva", "Finn"].map((name) => createUser(api, name)));
  users = [people.owner, people.editor, people.commenter, people.viewer, ...more];
  await Promise.all(users.slice(1).map((user) => people.setRole(user, "EDITOR")));
  six = await Promise.all(users.map((user) => openCanvas(api, boardId, user)));
});
afterEach(closeEveryone);

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Waits until everyone, a newcomer and the database have the same board, and returns it. */
async function converge(everyone = six) {
  await Promise.all(everyone.map((person) => person.allSaved()));
  const stored = await boardInDatabase(api, boardId);
  await Promise.all(everyone.map((person) => person.shows(stored)));
  const newcomer = await openCanvas(api, boardId, people.owner);
  await newcomer.shows(stored);
  newcomer.live.close();
  return stored;
}

/** Everyone starts with the same notes, one made by each person. */
async function notesByEveryone() {
  const ids = six.map((person, i) => person.add("sticky", i * 300));
  await converge();
  return ids;
}

/** The same choices in every run, so a failure can be repeated. */
function dice(seed: number) {
  return (sides: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * sides);
  };
}

it.each([1, 2, 3])("everyone doing everything at once ends with the same board (round %i)", { timeout: 60_000 }, async (seed) => {
  const roll = dice(seed);
  const shared = await notesByEveryone();
  const kept = shared[0]!;
  const typed: string[] = [];
  /** Deleted and never undone by the same person, so it has to stay away. */
  const gone = new Set<string>();

  await Promise.all(
    six.map(async (person, who) => {
      for (let i = 0; i < 30; i++) {
        const others = shared.slice(1).filter((id) => person.s().objects[id]);
        const some = others[roll(others.length || 1)];
        // Chitra types first, because the check of her typing below needs some.
        const kind = who === 2 && i === 0 ? 1 : roll(9);
        if (kind === 0) person.add((["sticky", "rect", "ellipse", "connector"] as const)[roll(4)], roll(900));
        else if (kind === 1) {
          const mark = `<${who}:${i}>`;
          person.type(kept, `${person.text(kept)}${mark}`);
          // Chitra never undoes, so nothing may take her typing away.
          if (who === 2) typed.push(mark);
        } else if (kind === 2 && who !== 2) person.s().undo();
        else if (kind === 3 && who !== 2) person.s().redo();
        else if (kind === 4 && some) person.type(some, `${person.text(some)}${who}`);
        else if (kind === 5 && some) {
          person.s().select([some]);
          person.s().setColor((["pink", "blue", "green"] as const)[roll(3)]!);
        } else if (kind === 6 && some) {
          person.s().begin();
          for (let step = 1; step <= 4; step++) {
            person.s().preview({ [some]: { x: step * 10 * who, y: step * 7 } });
            await pause(4);
          }
          if (roll(4) === 0) person.s().cancel();
          else person.s().commit();
        } else if (kind === 7 && who === 1 && gone.size < 2 && some) {
          // Asha deletes with a program of her own that has no undo.
          const program = await connected(api, boardId, users[1]!);
          // Its maker may have undone adding it since. Then there is nothing to delete, and a redo may bring it back.
          if (some in program.objects) {
            program.send(change(program, (doc) => writeChanges(doc, { [some]: null })));
            await program.allSaved();
            gone.add(some);
          }
          await program.disconnect();
        } else if (kind === 8 && who >= 3) {
          await person.goOffline();
          person.add("rect", roll(900));
          await pause(roll(60));
          await person.goOnline();
        }
        await pause(roll(12));
      }
    }),
  );

  const board = await converge();
  for (const id of gone) expect(board).not.toHaveProperty(id);
  expect(typed.length).toBeGreaterThan(0);
  for (const mark of typed) expect(board[kept]!.text).toContain(mark);
  for (const person of six) expect(person.status()).toMatchObject({ refusal: null, ended: null });

  // Going back and forth through everyone's whole history at once doesn't pull them apart either.
  await Promise.all(
    six.map(async (person) => {
      for (let i = 0; i < 60 && person.s().canUndo; i++) person.s().undo();
      await pause(roll(30));
      for (let i = 0; i < 60 && person.s().canRedo; i++) person.s().redo();
    }),
  );
  const again = await converge();
  for (const id of gone) expect(again).not.toHaveProperty(id);
});

it("a deletion beats five people's delayed edits, and only its author can take it back", async () => {
  const [id] = await notesByEveryone() as [string];
  const [olga, ...others] = six as [Person, ...Person[]];
  await Promise.all(others.map((person) => person.goOffline()));
  others.forEach((person, i) => {
    person.type(id, `${person.text(id)}[${i}]`);
    if (i % 2) (person.s().select([id]), person.s().setColor("pink"));
  });
  olga.remove(id);
  await olga.allSaved();
  // Their edits arrive one by one, in reverse order.
  for (const person of [...others].reverse()) {
    await person.goOnline();
    await person.allSaved();
    expect(await boardInDatabase(api, boardId)).not.toHaveProperty(id);
  }
  expect(await converge()).not.toHaveProperty(id);
  for (const person of others) for (let i = 0; i < 5; i++) person.s().undo();
  expect(await converge()).not.toHaveProperty(id);
  for (const person of others) while (person.s().canRedo) person.s().redo();
  await converge();
  olga.s().undo();
  const board = await converge();
  for (const i of others.keys()) expect(board[id]!.text).toContain(`[${i}]`);
});

it("a deletion counts against its maker's redo only if the object was there to delete", async () => {
  const maker = six[0]!;
  const removeByProgram = async (id: string) => {
    const program = await connected(api, boardId, users[1]!);
    const there = id in program.objects;
    const edit = change(program, (doc) => writeChanges(doc, { [id]: null }));
    if (there) {
      program.send(edit);
      await program.allSaved();
    }
    await program.disconnect();
    return there;
  };
  const undone = maker.add();
  await converge();
  maker.s().undo();
  await maker.allSaved();
  expect(await removeByProgram(undone)).toBe(false);
  maker.s().redo();
  expect(await converge()).toHaveProperty(undone);

  expect(await removeByProgram(undone)).toBe(true);
  await converge();
  while (maker.s().canUndo) maker.s().undo();
  while (maker.s().canRedo) maker.s().redo();
  expect(await converge()).not.toHaveProperty(undone);
});

it("nobody can act for one of the other five, and nobody is disturbed by the attempt", async () => {
  const ids = await notesByEveryone();
  six[0]!.remove(ids[0]!);
  const before = await converge();
  const rows = await savedRows(api, boardId);
  const sessions = await api.db.boardSession.findMany({ where: { boardId } });
  const owners = new Map(sessions.map(({ session, userId }) => [session, userId]));
  expect(new Set(owners.values())).toEqual(new Set(users.map(({ id }) => id)));

  const field = `deletedBy:${six[0]!.live.document().clientID}`;
  expect(owners.get(field.slice("deletedBy:".length))).toBe(users[0]!.id);
  for (const user of users.slice(1)) {
    const undelete = await connected(api, boardId, user);
    undelete.send(change(undelete, (doc) => doc.getMap<Y.Map<unknown>>("objects").get(ids[0]!)!.delete(field)));
    await undelete.isClosed(CLOSE.forged);
    const frame = await connected(api, boardId, user);
    frame.send(change(frame, (doc) => doc.getMap<Y.Map<unknown>>("objects").get(ids[1]!)!.set(field, true)));
    await frame.isClosed(CLOSE.forged);
  }
  expect(await savedRows(api, boardId)).toBe(rows);
  expect(await converge()).toEqual(before);
  for (const person of six) expect(person.network.connections).toBe(1);
});

it("cursors, selections and drags of all six follow connections and roles", { timeout: 40_000 }, async () => {
  const ids = await notesByEveryone();
  const rows = await savedRows(api, boardId);
  six.forEach((person, i) => {
    person.store.setState({ pointer: { x: i, y: i } });
    person.s().select([ids[i]!]);
    person.s().begin();
    person.s().preview({ [ids[i]!]: { x: i * 300, y: 500 } });
  });
  const names = ["Olga", "Asha", "Chitra", "Vik", "Eva", "Finn"];
  const seenBy = (person: Person) => person.s().people.map(({ name }) => name).sort();
  const without = (...away: string[]) => names.filter((name) => !away.includes(name)).sort();
  const height = (person: Person, id: string) => withPreview(person.s().objects[id]!, person.s().previews.get(id)).y;
  for (const [i, person] of six.entries()) {
    await expect.poll(() => seenBy(person)).toEqual(without(names[i]!));
    await expect.poll(() => ids.map((id) => height(person, id))).toEqual(Array(6).fill(500));
    expect(person.s().people.flatMap(({ selected }) => selected).sort()).toEqual(ids.filter((_, own) => own !== i).sort());
  }
  // Finn's connection drops, Eva becomes a viewer and Vik is removed, all while dragging.
  await six[5]!.goOffline();
  await people.setRole(users[4]!, "VIEWER");
  await api.call("DELETE", `/boards/${boardId}/members/${users[3]!.id}`, people.owner.token);
  await expect.poll(() => six[3]!.status().ended).toBe("noAccess");
  await expect.poll(() => six[4]!.s().readOnly).toBe(true);
  for (const [i, person] of six.slice(0, 3).entries()) {
    await expect.poll(() => seenBy(person)).toEqual(without(names[i]!, "Vik", "Finn"));
    await expect.poll(() => ids.map((id) => height(person, id))).toEqual([500, 500, 500, 0, 0, 0]);
  }
  expect(await savedRows(api, boardId)).toBe(rows);

  await six[5]!.goOnline();
  for (const person of six.filter((_, i) => i !== 3)) person.s().commit();
  const rest = six.filter((_, i) => i !== 3);
  const board = await converge(rest);
  expect(ids.map((id) => board[id]!.y)).toEqual([500, 500, 500, 0, 0, 500]);
  for (const person of rest) await expect.poll(() => person.s().previews.size).toBe(0);
  // Vik got nothing after being removed.
  expect(six[3]!.s().objects[ids[0]!]!.y).toBe(0);
});

it("roles changing in the middle of everyone's work: nothing slips through, the others lose nothing", { timeout: 40_000 }, async () => {
  const [kept] = await notesByEveryone() as [string];
  let working = true;
  const added: string[][] = six.map(() => []);
  const work = six.map(async (person, who) => {
    while (working) {
      if (!person.s().readOnly) {
        const id = person.add("sticky", who);
        added[who]!.push(id);
        person.type(kept, `${person.text(kept)}.`);
      }
      await pause(8);
    }
  });
  await pause(150);
  await people.setRole(users[1]!, "VIEWER");
  await people.setRole(users[2]!, "COMMENTER");
  await api.call("DELETE", `/boards/${boardId}/members/${users[3]!.id}`, people.owner.token);
  // Once these have been answered, not one more edit by the three can be stored.
  const stored = () => api.db.boardUpdate.findMany({ where: { boardId }, orderBy: { id: "asc" }, select: { data: true } });
  const after = (await stored()).length;
  await pause(300);
  // Long enough that the other three have had several more edits stored, however busy the computer is.
  await expect.poll(async () => (await stored()).length).toBeGreaterThan(after + 5);
  working = false;
  await Promise.all(work);
  const lowered = new Set(
    (await api.db.boardSession.findMany({ where: { boardId, userId: { in: users.slice(1, 4).map(({ id }) => id) } } })).map(({ session }) => session),
  );
  const late = (await stored()).slice(after).flatMap(({ data }) => [...Y.parseUpdateMeta(data).to.keys()].map(String));
  expect(late.length).toBeGreaterThan(0);
  expect(late.filter((session) => lowered.has(session))).toEqual([]);

  await expect.poll(() => six[3]!.status().ended).toBe("noAccess");
  const board = await converge(six.filter((_, i) => i !== 3));
  for (const who of [0, 4, 5]) for (const id of added[who]!) expect(board).toHaveProperty(id);
  expect(six.map((person) => person.s().readOnly)).toEqual([false, true, true, true, false, false]);

  // And back again, without reloading.
  await people.setRole(users[1]!, "EDITOR");
  await expect.poll(() => six[1]!.s().readOnly).toBe(false);
  const back = six[1]!.add();
  expect(await converge(six.filter((_, i) => i !== 3))).toHaveProperty(back);
});

it("a server restart in the middle of six people's work loses nothing", { timeout: 60_000 }, async () => {
  // Only one server may have a board open at a time, so nobody stays on the other one.
  closeEveryone();
  const first = await startApi();
  const everyone = await Promise.all(users.map((user) => openCanvas(first, boardId, user)));
  const ids: string[] = [];
  const work = (count: number) =>
    Promise.all(everyone.map(async (person, who) => {
      for (let i = 0; i < count; i++) {
        ids.push(person.add("sticky", who));
        await pause(5);
      }
    }));
  const busy = work(40);
  await pause(100);
  await first.stop();
  for (const person of everyone) person.network.restore(api);
  await busy;
  await Promise.all(everyone.map((person) => person.allSaved()));
  const board = await converge(everyone);
  expect(Object.keys(board).sort()).toEqual([...ids].sort());
});

it("six people import at the same time while they work: once each, and nothing shared is touched", { timeout: 40_000 }, async () => {
  const copy = Array.from({ length: 30 }, (_, i) => note(randomUUID(), { x: i, text: `old ${i}` }));
  const taken = copy[0]!;
  six[0]!.s().edit({ [taken.id]: { ...taken, text: "shared work" } });
  await converge();
  const send = (who: number, objects: unknown[]) =>
    api.call("POST", `/boards/${boardId}/import`, users[who]!.token, { objects });
  const own = six.map(() => Array.from({ length: 10 }, () => note(randomUUID())));
  const drawn: string[] = [];
  const [answers] = await Promise.all([
    // Everyone sends the same copy, twice, one of their own, and one that isn't valid.
    Promise.all(six.flatMap((_, who) => [
      send(who, copy), send(who, copy), send(who, own[who]!), send(who, [note(randomUUID()), { ...note(randomUUID()), color: "red" }]),
    ])),
    Promise.all(six.map(async (person) => {
      for (let i = 0; i < 20; i++) {
        drawn.push(person.add());
        await pause(5);
      }
    })),
  ]);
  const same = answers.filter((_, i) => i % 4 < 2);
  expect(same.map(({ body }) => body.added).sort((a, b) => b - a)).toEqual([29, ...Array(11).fill(0)]);
  expect(answers.filter((_, i) => i % 4 === 2).map(({ body }) => body.added)).toEqual(Array(6).fill(10));
  expect(answers.filter((_, i) => i % 4 === 3).map(({ status }) => status)).toEqual(Array(6).fill(422));
  const board = await converge();
  expect(Object.keys(board).sort()).toEqual([...copy, ...own.flat()].map(({ id }) => id).concat(drawn).sort());
  expect(board[taken.id]!.text).toBe("shared work");

  // Deleted since: another import doesn't bring it back.
  six[5]!.remove(copy[1]!.id);
  await converge();
  expect((await send(2, copy)).body).toEqual({ added: 0, known: 30 });
  expect(await converge()).not.toHaveProperty(copy[1]!.id);
});

it("twelve people edit while requests come in: nothing is lost, and everyone has the same board", { timeout: 60_000 }, async () => {
  const more = await Promise.all(Array.from({ length: 6 }, (_, i) => createUser(api, `Guest ${i}`)));
  await Promise.all(more.map((user) => people.setRole(user, "EDITOR")));
  const twelve = [...six, ...(await Promise.all(more.map((user) => openCanvas(api, boardId, user))))];
  const everyone = [...users, ...more];
  const path = `/boards/${boardId}/objects`;
  const request = async (method: string, address: string, who: number, body: object) => {
    const res = await api.call(method, address, everyone[who]!.token, body);
    expect([200, 201]).toContain(res.status);
    return res.body.id as string;
  };
  const shared = await request("POST", path, 0, { type: "sticky", x: 0, y: 0, w: 200, h: 200, text: "" });
  await Promise.all(twelve.map((person) => expect.poll(() => person.s().objects[shared]).toBeDefined()));

  const ids = [shared];
  const marks: string[] = [];
  const types = ["sticky", "rect", "ellipse", "text", "connector", "frame"] as const;
  await Promise.all([
    ...twelve.map(async (person, who) => {
      for (let i = 0; i < 15; i++) {
        const mark = `<${who}:${i}>`;
        marks.push(mark);
        person.type(shared, `${person.text(shared)}${mark}`);
        ids.push(person.add(types[i % 3], i * 10));
        await pause(10);
      }
    }),
    ...twelve.map(async (_, who) => {
      for (let i = 0; i < 15; i++) {
        ids.push(await request("POST", path, who, { type: types[i % 6], x: i, y: who, w: 100, h: 50, text: mark(who, i) }));
        await request("PATCH", `${path}/${shared}`, who, i % 2 ? { x: who, y: who } : { w: 200 + i });
      }
    }),
  ]);
  const board = await converge(twelve);
  expect(ids).toHaveLength(1 + 12 * 30);
  expect(Object.keys(board).sort()).toEqual([...ids].sort());
  for (const typed of marks) expect(board[shared]!.text).toContain(typed);
  expect(board[shared]!.x).toBe(board[shared]!.y);
  for (const person of twelve) expect(person.status()).toMatchObject({ refusal: null, ended: null });
  const { body } = await api.call("GET", path, everyone[3]!.token);
  expect(Object.fromEntries(body.objects.map((o: { id: string }) => [o.id, o]))).toEqual(board);
});

const mark = (who: number, i: number) => `api ${who}:${i}`;
