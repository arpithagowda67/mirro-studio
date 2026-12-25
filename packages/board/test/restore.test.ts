import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createHistory, isAcceptable, readObjects, restoreObjects, reviewChanges, writeChanges, writeText, type CanvasObject } from "../src/index.ts";
import { note } from "./helpers.ts";

/** The server, Asha and Ben, who only exchange anything with `sync`. */
function people() {
  const [server, a, b] = [new Y.Doc(), new Y.Doc(), new Y.Doc()] as const;
  const docs = [server, a, b];
  const sync = (...among: Y.Doc[]) => {
    const group = among.length > 0 ? among : docs;
    for (let round = 0; round < 2; round++) {
      for (const from of group) for (const to of group) if (from !== to) Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
    }
  };
  const [asha, ben] = [createHistory(a), createHistory(b)];
  const version = () => Object.values(readObjects(server));
  /** Restoring happens in a session of its own, as on the server. */
  function restore(to: CanvasObject[]) {
    const fresh = new Y.Doc();
    Y.applyUpdate(fresh, Y.encodeStateAsUpdate(server));
    const result = restoreObjects(fresh, to);
    Y.applyUpdate(server, Y.encodeStateAsUpdate(fresh));
    return result;
  }
  const agree = () => {
    sync();
    const shown = docs.map(readObjects);
    expect(shown[1]).toEqual(shown[0]);
    expect(shown[2]).toEqual(shown[0]);
    return shown[0]!;
  };
  return { server, a, b, asha, ben, sync, version, restore, agree };
}
const byId = (objects: CanvasObject[]) => Object.fromEntries(objects.map((o) => [o.id, o]));

describe("restoring", () => {
  it("brings back positions, colours, text, deleted objects and frames, and removes newer objects", () => {
    const { asha, ben, sync, version, restore, agree } = people();
    asha.edit({ moved: note("moved"), typed: note("typed", { text: "old words" }), gone: note("gone", { text: "keep me" }), f: note("f", { type: "frame", w: 900, h: 900, text: "Plan" }), same: note("same") });
    sync();
    const then = version();
    asha.edit({ moved: { x: 70, y: 80, color: "pink" }, gone: null, f: { w: 10, text: "Other" } });
    sync();
    ben.type("typed", "old words", "new text");
    ben.edit({ extra: note("extra") });
    sync();
    expect(restore(then)).toEqual({ changed: 3, removed: 1, returned: 1 });
    expect(agree()).toEqual(byId(then));
  });

  it("does nothing at all if the board already looks like that", () => {
    const { server, asha, sync, version } = people();
    asha.edit({ n: note("n", { text: "hello" }) });
    sync();
    const before = Y.encodeStateAsUpdate(server);
    expect(restoreObjects(server, version())).toEqual({ changed: 0, removed: 0, returned: 0 });
    expect(Y.encodeStateAsUpdate(server)).toEqual(before);
  });

  it("can be taken back and repeated, any number of times, without copies", () => {
    const { asha, sync, version, restore, agree } = people();
    asha.edit({ a: note("a"), b: note("b", { text: "b" }) });
    sync();
    const first = version();
    asha.edit({ a: null, c: note("c"), b: { text: "changed" } });
    sync();
    const second = version();
    for (let i = 0; i < 5; i++) {
      restore(first);
      expect(agree()).toEqual(byId(first));
      restore(second);
      expect(agree()).toEqual(byId(second));
    }
  });

  it("brings back an object whose creation was undone, and one deleted by several people at once", () => {
    const { a, b, asha, sync, version, restore, agree } = people();
    asha.edit({ n: note("n") });
    sync();
    const then = version();
    writeChanges(a, { n: null });
    writeChanges(b, { n: null });
    sync();
    restore(then);
    expect(agree()).toEqual(byId(then));

    asha.edit({ m: note("m") });
    sync();
    const withM = version();
    asha.undo();
    sync();
    expect(version()).toEqual(then);
    restore(withM);
    expect(agree()).toEqual(byId(withM));
  });

  it("leaves types it can't read alone, and never damages the document", () => {
    const { server, asha, sync, version } = people();
    asha.edit({ n: note("n", { text: "one" }) });
    sync();
    const then = version();
    server.getMap("objects").set("future", new Y.Map([["type", "hologram"]]));
    writeText(server, "n", "one", "two");
    const review = reviewChanges(server);
    restoreObjects(server, then);
    const { damage, touched } = review();
    expect(damage).toBe(false);
    expect([...touched]).toEqual(["n"]);
    expect(isAcceptable(server, "n")).toBe(true);
    expect((server.getMap("objects").get("future") as Y.Map<unknown>).size).toBe(1);
  });
});

describe("edits that didn't know of the restore", () => {
  /** A note that Asha deleted and Ben hasn't heard of. */
  function deleted() {
    const all = people();
    all.asha.edit({ n: note("n", { text: "hello" }) });
    all.sync();
    const then = all.version();
    all.asha.edit({ n: null });
    all.sync(all.server, all.a);
    return { ...all, then };
  }

  it("a late edit still doesn't bring back a deleted object, but counts once it was restored", () => {
    const { ben, restore, then, agree } = deleted();
    ben.edit({ n: { color: "pink" } });
    expect(agree()).toEqual({});
    restore(then);
    expect(agree().n).toMatchObject({ color: "yellow", text: "hello" });

    const other = deleted();
    other.ben.edit({ n: { color: "pink" } });
    other.restore(other.then);
    expect(other.agree().n).toMatchObject({ color: "pink", text: "hello" });
  });

  it("a deletion that arrives late still wins over the restore", () => {
    const { ben, restore, then, agree } = deleted();
    ben.edit({ n: null });
    restore(then);
    expect(agree()).toEqual({});
  });

  it("new objects stay, and edits of an object that the restore removes don't bring it back", () => {
    const { asha, ben, sync, version, restore, agree } = people();
    const then = version();
    asha.edit({ n: note("n") });
    sync();
    ben.edit({ n: { x: 5, y: 5 }, mine: note("mine") });
    restore(then);
    expect(Object.keys(agree())).toEqual(["mine"]);
  });

  it("for the same field, everybody ends up with one of the two values, and a position is never mixed", () => {
    const winners = new Set<number>();
    for (let i = 0; i < 60; i++) {
      const { asha, ben, sync, version, restore, agree } = people();
      asha.edit({ n: note("n") });
      sync();
      const then = version();
      asha.edit({ n: { x: 9, y: 9 } });
      sync();
      ben.edit({ n: { x: 50, y: 50 } });
      restore(then);
      const { x, y } = agree().n!;
      expect(y).toBe(x);
      winners.add(x);
    }
    expect([...winners].sort((a, b) => a - b)).toEqual([0, 50]);
  });

  it("words typed at the same moment don't end up inside the restored text", () => {
    for (let i = 0; i < 40; i++) {
      const { asha, ben, sync, version, restore, agree } = people();
      asha.edit({ n: note("n", { text: "restored words" }) });
      sync();
      const then = version();
      asha.type("n", "restored words", "resting birds");
      sync();
      ben.type("n", "resting birds", "resting late birds");
      restore(then);
      const { text } = agree().n!;
      expect(text).toContain("restored words");
      expect(text).toContain("late");
    }
  });
});

describe("undo", () => {
  it("starts afresh: otherwise undoing an old text deletion would double the text", () => {
    const { asha, sync, version, restore, agree } = people();
    asha.edit({ n: note("n", { text: "hello" }) });
    sync();
    const then = version();
    asha.type("n", "hello", "");
    sync();
    restore(then);
    sync();
    asha.clear();
    expect(asha.canUndo()).toBe(false);
    expect(asha.undo().status).toBe("empty");
    expect(agree().n!.text).toBe("hello");
    asha.edit({ n: { color: "pink" } });
    expect(agree().n!.color).toBe("pink");
    asha.undo();
    expect(agree().n!.color).toBe("yellow");
    asha.redo();
    expect(agree().n!.color).toBe("pink");
  });

  it("of a deletion, by someone who doesn't know of the restore yet, does no harm", () => {
    const { a, server, asha, sync, version, restore, agree } = people();
    asha.edit({ n: note("n") });
    sync();
    const then = version();
    asha.edit({ n: null });
    sync();
    asha.undo();
    restore(then);
    sync(server, a);
    expect(agree()).toEqual(byId(then));
  });
});
