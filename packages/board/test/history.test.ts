import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { note, openBoard, slowLink, sync, type Browser } from "./helpers.ts";

let asha: Browser;
let ben: Browser;
beforeEach(() => {
  asha = openBoard();
  ben = openBoard();
});
const expectSame = () => expect(asha.objects).toEqual(ben.objects);

it("shows why plain Yjs undo isn't enough: it deletes text that is still on its way", () => {
  const objects = asha.doc.getMap("objects");
  const plain = new Y.UndoManager(objects, { trackedOrigins: new Set(["asha"]) });
  asha.doc.transact(() => objects.set("n", new Y.Map([["text", new Y.Text()]])), "asha");
  sync(asha, ben);
  ben.doc.getMap<Y.Map<Y.Text>>("objects").get("n")!.get("text")!.insert(0, "Ben's idea");
  plain.undo();
  sync(asha, ben);
  expect([objects.size, ben.doc.getMap("objects").size]).toEqual([0, 0]);
});

describe("Asha creates a note and undoes that", () => {
  beforeEach(() => {
    asha.edit({ n: note("n") });
    sync(asha, ben);
  });

  it("nobody else touched it: it goes away for both, and redo brings it back", () => {
    expect(asha.history.undo()).toEqual({ status: "done", kept: [] });
    sync(asha, ben);
    expect([asha.objects, ben.objects]).toEqual([{}, {}]);
    asha.history.redo();
    sync(asha, ben);
    expect(ben.objects).toEqual({ n: note("n") });
    expectSame();
  });

  it("Ben's typing has arrived: the note stays, and Asha is told", () => {
    ben.type("n", "Ben's idea");
    sync(asha, ben);
    expect(asha.history.undo()).toEqual({ status: "done", kept: ["n"] });
    sync(asha, ben);
    expect(asha.objects).toEqual({ n: note("n", { text: "Ben's idea" }) });
    expectSame();
  });

  it("Ben's typing has not arrived: the note comes back with his text when it does", () => {
    ben.type("n", "Ben's idea");
    expect(asha.history.undo()).toEqual({ status: "done", kept: [] });
    expect(asha.objects).toEqual({});
    sync(asha, ben);
    expect(asha.objects).toEqual({ n: note("n", { text: "Ben's idea" }) });
    expectSame();
  });

  it("Ben starts typing after the undo, before hearing of it: his text is safe", () => {
    asha.history.undo();
    ben.type("n", "Ben's idea");
    sync(asha, ben);
    expect(asha.text("n")).toBe("Ben's idea");
    expectSame();
  });

  it("slow network, any order of arrival: the note never leaves Ben's screen", () => {
    const [toBen, toAsha] = [slowLink(asha, ben), slowLink(ben, asha)];
    for (const text of ["B", "Be", "Ben"]) ben.type("n", text);
    asha.history.undo();
    toBen.deliver();
    expect(ben.text("n")).toBe("Ben");
    // The last letter overtakes the others.
    toAsha.deliver(1, (length) => length - 1);
    toAsha.deliver();
    expect(asha.text("n")).toBe("Ben");
    expectSame();
  });

  it("one of them is disconnected while both keep working: nothing Ben did is lost", () => {
    ben.type("n", "first");
    ben.edit({ n: { color: "pink" } });
    asha.edit({ other: note("other") });
    asha.history.undo();
    asha.history.undo();
    ben.type("n", "first, second");
    expect(asha.objects).toEqual({});
    sync(asha, ben);
    expect(asha.objects).toEqual({ n: note("n", { text: "first, second", color: "pink" }) });
    expectSame();
  });

  it("redo and undo after Ben's late typing arrived change nothing of his", () => {
    ben.type("n", "Ben's idea");
    asha.history.undo();
    sync(asha, ben);
    const steps = [asha.history.redo, asha.history.undo, asha.history.redo, asha.history.undo];
    for (const step of steps) {
      expect(step().status).toBe("done");
      sync(asha, ben);
      expect(asha.objects).toEqual({ n: note("n", { text: "Ben's idea" }) });
      expectSame();
    }
  });

  it("redo before Ben's late typing arrives is fine too", () => {
    ben.type("n", "Ben's idea");
    asha.history.undo();
    asha.history.redo();
    sync(asha, ben);
    expect(asha.text("n")).toBe("Ben's idea");
    expectSame();
  });

  it("protects a change that isn't text", () => {
    ben.edit({ n: { color: "pink" } });
    asha.history.undo();
    sync(asha, ben);
    expect(asha.objects.n!.color).toBe("pink");
    expectSame();
  });

  it("protects work that Ben undid and then redid", () => {
    ben.type("n", "Ben's idea");
    ben.history.undo();
    sync(asha, ben);
    asha.history.undo();
    ben.history.redo();
    sync(asha, ben);
    expect(asha.text("n")).toBe("Ben's idea");
    expectSame();
  });

  it("works with a third person, whose edit only one of them has seen", () => {
    const chitra = openBoard();
    sync(asha, ben, chitra);
    chitra.type("n", "Chitra");
    sync(chitra, ben);
    asha.history.undo();
    sync(asha, ben);
    expect(asha.text("n")).toBe("Chitra");
    sync(asha, ben, chitra);
    expect(chitra.objects).toEqual(asha.objects);
  });
});

it("typing in the same step as the creation: undo takes back only Asha's own letters", () => {
  asha.edit({ n: note("n") });
  asha.type("n", "Asha", { extend: true });
  sync(asha, ben);
  ben.type("n", "Asha and Ben");
  expect(asha.history.undo().status).toBe("done");
  expect(asha.objects).toEqual({});
  sync(asha, ben);
  expect(asha.text("n")).toBe(" and Ben");
  expectSame();
  asha.history.redo();
  sync(asha, ben);
  expect(ben.text("n")).toBe("Asha and Ben");
});

it("one step created several notes: only the untouched ones go away", () => {
  asha.edit({ a: note("a"), b: note("b"), c: note("c") });
  sync(asha, ben);
  ben.type("b", "keep me");
  sync(asha, ben);
  expect(asha.history.undo()).toEqual({ status: "done", kept: ["b"] });
  sync(asha, ben);
  expect(Object.keys(ben.objects)).toEqual(["b"]);
  asha.history.redo();
  sync(asha, ben);
  expect(Object.keys(ben.objects).sort()).toEqual(["a", "b", "c"]);
  expect(ben.text("b")).toBe("keep me");
});

describe("deleting with the Delete key", () => {
  beforeEach(() => {
    asha.edit({ n: note("n") });
    sync(asha, ben);
    ben.type("n", "seen");
    sync(asha, ben);
  });

  it("removes a note including others' text that Asha could see; undo restores all of it", () => {
    asha.edit({ n: null });
    sync(asha, ben);
    expect([asha.objects, ben.objects]).toEqual([{}, {}]);
    asha.history.undo();
    sync(asha, ben);
    expect(ben.objects).toEqual({ n: note("n", { text: "seen" }) });
    asha.history.redo();
    sync(asha, ben);
    expect([asha.objects, ben.objects]).toEqual([{}, {}]);
  });

  /** Ben's work, done before he hears of the deletion. None of it may bring the note back. */
  const unseen: [string, () => void][] = [
    ["types", () => ben.type("n", "seen, unseen")],
    ["moves it", () => ben.edit({ n: { x: 5, y: 5 } })],
    ["recolours it", () => ben.edit({ n: { color: "pink" } })],
    ["undoes his typing", () => ben.history.undo()],
    ["undoes and redoes his typing", () => (ben.history.undo(), ben.history.redo())],
    ["deletes it and undoes that", () => (ben.edit({ n: null }), ben.history.undo())],
  ];

  it.each(unseen)("wins when Ben %s and that arrives later", (_what, work) => {
    const toAsha = slowLink(ben, asha);
    work();
    asha.edit({ n: null });
    toAsha.deliver();
    expect(asha.objects).toEqual({});
    sync(asha, ben);
    expect([asha.objects, ben.objects]).toEqual([{}, {}]);
  });

  it.each(unseen)("wins when Ben %s after the deletion, before hearing of it", (_what, work) => {
    asha.edit({ n: null });
    work();
    sync(asha, ben);
    expect([asha.objects, ben.objects]).toEqual([{}, {}]);
  });

  it("wins over late edits in any order of arrival, also when they arrive twice", () => {
    const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    for (const order of orders) {
      const [a, b, late] = [openBoard(), openBoard(), openBoard()];
      a.edit({ n: note("n") });
      sync(a, b, late);
      const [fromBen, fromAsha] = [slowLink(b, a), slowLink(a, late)];
      for (const text of ["B", "Be", "Ben"]) b.type("n", text);
      a.edit({ n: null });
      const updates = [...fromBen.waiting];
      for (const i of [...order, ...order]) {
        Y.applyUpdate(a.doc, updates[i]!, "network");
        expect(a.objects).toEqual({});
      }
      // For someone who gets Ben's edits first, the deletion comes last and still wins.
      for (const i of order) Y.applyUpdate(late.doc, updates[i]!, "network");
      expect(late.text("n")).toBe("Ben");
      fromAsha.deliver();
      expect(late.objects).toEqual({});
    }
  });

  it.each(["Asha", "Ben"])("wins after %s reconnects with a lot of offline work", (offline) => {
    const chitra = openBoard();
    sync(asha, ben, chitra);
    const online = offline === "Asha" ? ben : asha;
    asha.edit({ n: null });
    sync(online, chitra);
    for (const text of ["x", "xy", "xyz"]) ben.type("n", text);
    ben.edit({ n: { x: 9 }, other: note("other") });
    sync(online, chitra);
    sync(asha, ben, chitra);
    for (const browser of [asha, ben, chitra]) expect(browser.objects).toEqual({ other: note("other") });
  });

  it("wins over an undo or redo of the creation at the same moment", () => {
    // Which of two writes to one field Yjs keeps depends on random session numbers, so try many.
    for (let i = 0; i < 20; i++) {
      for (const redo of [false, true]) {
        const [a, b] = [openBoard(), openBoard()];
        a.edit({ n: note("n") });
        sync(a, b);
        b.type("n", "Ben");
        b.edit({ n: null });
        a.history.undo();
        if (redo) a.history.redo();
        sync(a, b);
        expect([a.objects, b.objects]).toEqual([{}, {}]);
      }
    }
  });

  it("both delete at once: it stays deleted until both have undone that", () => {
    asha.edit({ n: null });
    ben.edit({ n: null });
    sync(asha, ben);
    asha.history.undo();
    sync(asha, ben);
    expect([asha.objects, ben.objects]).toEqual([{}, {}]);
    ben.history.undo();
    sync(asha, ben);
    expect(asha.text("n")).toBe("seen");
    expectSame();
  });

  it("undo of the deletion restores the note with typing that arrived meanwhile", () => {
    ben.type("n", "seen, unseen");
    asha.edit({ n: null });
    sync(asha, ben);
    expect(asha.objects).toEqual({});
    asha.history.undo();
    sync(asha, ben);
    expect(asha.text("n")).toBe("seen, unseen");
    expectSame();
  });

  it("redo of a deletion deletes again, whatever Ben did since; undo gives it all back", () => {
    for (const received of [true, false]) {
      asha.edit({ n: null });
      asha.history.undo();
      sync(asha, ben);
      ben.type("n", `${ben.text("n")}!`);
      const text = ben.text("n");
      if (received) sync(asha, ben);
      asha.history.redo();
      sync(asha, ben);
      expect([asha.objects, ben.objects]).toEqual([{}, {}]);
      asha.history.undo();
      sync(asha, ben);
      expect(asha.text("n")).toBe(text);
      expectSame();
    }
  });

  it("still protects the note after its creator moved, deleted and restored it", () => {
    asha.edit({ n: { x: 50, y: 50 } });
    asha.edit({ n: null });
    asha.history.undo();
    asha.history.undo();
    expect(asha.history.undo().kept).toEqual(["n"]);
    expect(asha.history.undo().status).toBe("empty");
    expect(asha.objects).toEqual({ n: note("n", { text: "seen" }) });
  });
});

describe("one press of undo is one step", () => {
  it("a kept note does not cause an older step to be undone", () => {
    asha.edit({ older: note("older") });
    asha.edit({ n: note("n") });
    sync(asha, ben);
    ben.type("n", "Ben");
    sync(asha, ben);
    expect(asha.history.undo()).toEqual({ status: "done", kept: ["n"] });
    expect(Object.keys(asha.objects).sort()).toEqual(["n", "older"]);
    expect(asha.history.undo()).toEqual({ status: "done", kept: [] });
    expect(Object.keys(asha.objects)).toEqual(["n"]);
  });

  it("neither does a step whose changes were all replaced by someone else", () => {
    asha.edit({ n: note("n") });
    asha.edit({ n: { color: "pink" } });
    sync(asha, ben);
    ben.edit({ n: { color: "green" } });
    sync(asha, ben);
    expect(asha.history.undo()).toEqual({ status: "replaced", kept: [] });
    expect(asha.objects.n!.color).toBe("green");
    expect(asha.history.canUndo()).toBe(true);
    // The same for redo: Asha recolours, undoes, and Ben recolours before her redo.
    asha.edit({ n: { color: "blue" } });
    asha.history.undo();
    sync(asha, ben);
    ben.edit({ n: { color: "orange" } });
    sync(asha, ben);
    expect(asha.history.redo().status).toBe("replaced");
    expect(asha.objects.n!.color).toBe("orange");
  });

  it("starts a new step when extending right after an undo", () => {
    asha.edit({ n: note("n") });
    asha.edit({ n: { color: "pink" } });
    asha.edit({ n: { x: 1 } });
    asha.history.undo();
    asha.edit({ n: { x: 1 } }, { extend: true });
    asha.edit({ n: { x: 2 } }, { extend: true });
    asha.history.undo();
    expect(asha.objects.n).toMatchObject({ x: 0, color: "pink" });
  });

  it("keeps redo after an edit that changed nothing", () => {
    asha.edit({ n: note("n") });
    asha.history.undo();
    asha.edit({ gone: { x: 5 } });
    expect(asha.history.canRedo()).toBe(true);
  });
});

describe("undoing other edits", () => {
  beforeEach(() => {
    asha.edit({ n: note("n", { text: "plan" }) });
    sync(asha, ben);
  });

  it("removes only your own letters", () => {
    asha.type("n", "plan ABC");
    sync(asha, ben);
    ben.type("n", "plan AxyBC");
    asha.history.undo();
    sync(asha, ben);
    expect(asha.text("n")).toBe("planxy");
    expectSame();
  });

  it("does not overwrite a field that someone changed later", () => {
    asha.edit({ n: { color: "pink", z: 5 } });
    sync(asha, ben);
    ben.edit({ n: { color: "green" } });
    sync(asha, ben);
    asha.history.undo();
    expect(asha.objects.n).toMatchObject({ color: "green", z: 1 });
  });

  it("leaves a note where the last person put it, not halfway", () => {
    asha.edit({ n: { x: 100, y: 100 } });
    sync(asha, ben);
    ben.edit({ n: { x: 100, y: 300 } });
    sync(asha, ben);
    asha.history.undo();
    expect(asha.objects.n).toMatchObject({ x: 100, y: 300 });
  });

  it("does not bring back a note that someone else deleted", () => {
    asha.edit({ n: { color: "pink" } });
    sync(asha, ben);
    ben.edit({ n: null });
    sync(asha, ben);
    asha.history.undo();
    asha.history.undo();
    sync(asha, ben);
    expect([asha.objects, ben.objects]).toEqual([{}, {}]);
  });

  it("never undoes the other person's steps, in either browser", () => {
    ben.edit({ m: note("m") });
    asha.edit({ n: { x: 10 } });
    sync(asha, ben);
    for (let i = 0; i < 5; i++) asha.history.undo();
    sync(asha, ben);
    expect(Object.keys(asha.objects)).toEqual(["m"]);
    ben.history.undo();
    sync(asha, ben);
    expect(asha.objects).toEqual({});
  });
});

describe("two people change the same field at the same moment", () => {
  // Whose value wins depends on the session numbers, so try both ways round.
  const pairs = [[1, 2], [2, 1]] as const;
  const open = (session: number) => {
    const browser = openBoard();
    browser.doc.clientID = session;
    return browser;
  };

  it.each(pairs)("undo and redo never leave the field empty (sessions %i and %i)", (first, second) => {
    const [a, b] = [open(first), open(second)];
    a.edit({ n: note("n") });
    sync(a, b);
    a.edit({ n: { color: "pink", x: 10, y: 10 } });
    b.edit({ n: { color: "green", x: 20, y: 20 } });
    sync(a, b);
    const winner = a.objects.n!;
    for (const kind of ["undo", "redo", "undo"] as const) {
      a.history[kind]();
      sync(a, b);
      expect(a.objects.n).toMatchObject({ x: expect.any(Number), y: expect.any(Number), color: expect.any(String) });
      expect(b.objects).toEqual(a.objects);
      // Ben's choice is still there if it won, and nobody's older one comes back in its place.
      if (winner.color === "green") expect(a.objects.n).toEqual(winner);
    }
  });

  it("also when both undo and redo at once", () => {
    for (const [first, second] of pairs) {
      const [a, b] = [open(first), open(second)];
      a.edit({ n: note("n") });
      sync(a, b);
      for (const round of [1, 2, 3]) {
        a.edit({ n: { color: "pink", x: round, y: round } });
        b.edit({ n: { color: "green", x: -round, y: -round } });
        if (round !== 2) sync(a, b);
      }
      for (const kind of ["undo", "undo", "redo", "undo", "undo", "redo", "redo"] as const) {
        a.history[kind]();
        b.history[kind]();
        sync(a, b);
        expect(Object.keys(a.objects)).toEqual(["n"]);
        expect(b.objects).toEqual(a.objects);
      }
    }
  });

  it("undo still removes a field that didn't exist before", () => {
    const a = openBoard();
    a.edit({ n: note("n") });
    a.edit({ n: { later: 1 } as object });
    a.history.undo();
    expect(a.objects.n).toEqual(note("n"));
  });
});

/** A repeatable random number generator, so a failing run can be repeated. */
function random(seed: number) {
  return (max: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * max);
  };
}

/**
 * Asha and Ben work at random over a slow network that delivers out of order. Checks that they end up
 * with the same board, that every deleted note is gone, and that all of Ben's words are in the others.
 */
it.each([1, 101, 201])("100 random sessions on a slow network: deletions win, undo loses nothing (from seed %i)", { timeout: 30_000 }, (first) => {
  // How often Asha undid or deleted something while Ben's typing in it was still on its way.
  const late = { undo: 0, delete: 0 };
  for (let seed = first; seed < first + 100; seed++) {
    const pick = random(seed);
    const [a, b] = [openBoard(), openBoard()];
    const [toBen, toAsha] = [slowLink(a, b), slowLink(b, a)];
    const words = new Map<string, string>();
    // What should be deleted: Asha's steps that are in force now, and what Ben deleted.
    const done: { deletes?: string }[] = [];
    let undone: typeof done = [];
    const deletedByBen = new Set<string>();
    const act = (step: (typeof done)[number]) => (done.push(step), (undone = []));
    const unseenWords = (before: Browser["objects"]) =>
      [...words].filter(([word, on]) => before[on] && !a.objects[on] && !before[on].text.includes(word)).length;

    for (let step = 10; step < 40; step++) {
      const before = a.objects;
      const ids = Object.keys(before).sort();
      const id = ids[pick(ids.length)];
      const action = pick(15);
      if (action <= 2 || !id) {
        a.edit({ [`n${step}`]: note(`n${step}`) });
        act({});
      } else if (action === 3) {
        a.edit({ [id]: { x: step, y: step } });
        act({});
      } else if (action === 4) {
        a.type(id, `${before[id]!.text}a`);
        act({});
      } else if (action <= 7) {
        a.history.undo();
        if (done.length) undone.push(done.pop()!);
        late.undo += unseenWords(before);
      } else if (action === 8) {
        a.history.redo();
        if (undone.length) done.push(undone.pop()!);
      } else if (action === 9) {
        a.edit({ [id]: null });
        act({ deletes: id });
        late.delete += unseenWords(before);
      } else if (action <= 13) {
        toBen.deliver(pick(8), pick);
        const seenByBen = b.objects;
        const targets = Object.keys(seenByBen).sort();
        // Mostly the newest note, which is the one Asha is most likely to undo.
        const target = pick(3) ? targets.at(-1) : targets[pick(targets.length)];
        if (!target) continue;
        if (action === 13 && pick(3) === 0) {
          b.edit({ [target]: null });
          deletedByBen.add(target);
        } else {
          b.type(target, `${seenByBen[target]!.text}<${step}>`);
          words.set(`<${step}>`, target);
        }
      } else toAsha.deliver(1 + pick(4), pick);
    }
    toBen.deliver(Infinity, pick);
    toAsha.deliver(Infinity, pick);
    const objects = a.objects;
    if (JSON.stringify(objects) !== JSON.stringify(b.objects)) expect(objects, `seed ${seed}`).toEqual(b.objects);
    const deleted = new Set([...deletedByBen, ...done.flatMap((step) => step.deletes ?? [])]);
    for (const id of deleted) if (objects[id]) expect.fail(`seed ${seed}: ${id} came back`);
    for (const [word, on] of words) {
      if (!deleted.has(on) && !objects[on]?.text.includes(word)) expect.fail(`seed ${seed}: lost ${word} in ${on}`);
    }
  }
  // The sessions must contain the cases this test is about.
  expect(late.undo).toBeGreaterThan(20);
  expect(late.delete).toBeGreaterThan(20);
});

it("four people changing, undoing and redoing the same fields: every update leaves every object whole", { timeout: 30_000 }, () => {
  for (let seed = 1; seed <= 300; seed++) {
    const pick = random(seed);
    const people = [1, 2, 3, 4].map((session) => {
      const browser = openBoard();
      browser.doc.clientID = session * 1000 + pick(1000);
      return browser;
    });
    // Made by someone else, because undoing the creation may take the notes away.
    const creator = openBoard();
    creator.edit({ m: note("m"), n: note("n") });
    sync(creator, ...people);
    // The server checks the board after every single update, so nothing may be missing in between.
    const server = openBoard();
    Y.applyUpdate(server.doc, Y.encodeStateAsUpdate(people[0]!.doc), "network");
    // As in the app, everything goes through the server: it passes each update on in the order it came.
    const links = people.map((person) => slowLink(person, server));
    const passedOn: Uint8Array[][] = people.map(() => []);
    server.doc.on("update", (update: Uint8Array) => passedOn.forEach((waiting) => waiting.push(update)));
    const receive = (who: number, count: number) => {
      for (const update of passedOn[who]!.splice(0, count)) Y.applyUpdate(people[who]!.doc, update, "network");
    };
    const whole = () => {
      if (Object.keys(server.objects).length !== 2) expect.fail(`seed ${seed}: an object lost a field: ${JSON.stringify(server.doc.toJSON())}`);
    };
    for (let step = 0; step < 60; step++) {
      const who = pick(4);
      const person = people[who]!;
      const id = pick(2) ? "m" : "n";
      const action = pick(9);
      if (action === 0) person.edit({ [id]: { x: step, y: step } });
      else if (action === 1) person.edit({ [id]: { color: (["pink", "blue", "green"] as const)[pick(3)]! } });
      else if (action <= 3) person.history.undo();
      else if (action === 4) person.history.redo();
      else if (action <= 6) receive(who, 1 + pick(4));
      else {
        links[who]!.deliver(1);
        whole();
      }
    }
    for (const link of links) while (link.waiting.length > 0) (link.deliver(1), whole());
    people.forEach((_, who) => receive(who, Infinity));
    for (const person of people) expect(person.objects, `seed ${seed}`).toEqual(server.objects);
  }
});
