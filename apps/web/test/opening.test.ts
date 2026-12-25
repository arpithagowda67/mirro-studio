import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { SignJWT } from "jose";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import * as Y from "yjs";
import { createHistory, readObjects, toBase64, type Changes, type JoinMessage, type ServerMessage } from "@mirro/board";
import { startApi, type TestApi } from "../../server/test/helpers.ts";
import { boardInDatabase, note, setupBoard } from "../../server/test/live-helpers.ts";
import { createLiveBoard } from "../src/canvas/live.ts";
import { userIdOf } from "../src/lib/token.ts";
import { closeEveryone, openCanvas } from "./live-helpers.ts";

const notes = (count: number): Changes => Object.fromEntries(Array.from({ length: count }, (_, i) => [`n${i}`, note(`n${i}`, { z: i, text: `Note ${i}` })]));

describe("a large board on the real server", () => {
  let api: TestApi;
  beforeAll(async () => {
    api = await startApi();
  });
  afterAll(() => api.stop());
  afterEach(closeEveryone);

  it("opens complete while someone keeps editing it, and can be edited and undone at once", async () => {
    const people = await setupBoard(api);
    const ben = await openCanvas(api, people.boardId, people.owner);
    ben.s().edit(notes(1500));
    await ben.allSaved();
    // Edits keep arriving while the others open the board and unpack it.
    let x = 0;
    const editing = setInterval(() => ben.s().edit({ n0: { x: ++x }, [`late${x}`]: note(`late${x}`) }), 5);
    const [asha, vik] = await Promise.all([openCanvas(api, people.boardId, people.editor), openCanvas(api, people.boardId, people.viewer)]);
    expect(Object.keys(asha.s().objects).length).toBeGreaterThanOrEqual(1500);
    clearInterval(editing);

    const id = asha.add();
    asha.s().edit({ n1: { x: 5 } });
    asha.s().undo();
    await Promise.all([asha.allSaved(), ben.allSaved()]);
    const stored = await boardInDatabase(api, people.boardId);
    expect(stored).toMatchObject({ [id]: {}, n0: { x }, n1: { x: 0 } });
    expect(Object.keys(stored)).toHaveLength(1501 + x);
    for (const person of [asha, ben, vik]) await person.shows(stored);
    expect(asha.live.shared.canUndo()).toBe(true);
    expect(vik.live.shared.canUndo()).toBe(false);
  });

  it("comes back after a lost connection with the edits both sides made meanwhile", async () => {
    const people = await setupBoard(api);
    const [ben, asha] = await Promise.all([openCanvas(api, people.boardId, people.owner), openCanvas(api, people.boardId, people.editor)]);
    await asha.goOffline();
    ben.s().edit(notes(800));
    await ben.allSaved();
    const mine = asha.add();
    await asha.goOnline();
    await Promise.all([asha.allSaved(), ben.shows({ ...(notes(800) as object), [mine]: expect.anything() })]);
    await asha.shows(await boardInDatabase(api, people.boardId));
  });
});

describe("the compressed message", () => {
  const servers: WebSocketServer[] = [];
  afterEach(() => vi.unstubAllGlobals());
  afterEach(() => servers.splice(0).forEach((server) => (server.clients.forEach((client) => client.terminate()), server.close())));

  /** A stand-in for the server that answers each join as told. */
  async function answering(...answers: ((socket: WebSocket) => void)[]) {
    const joins: JoinMessage[] = [];
    const server = new WebSocketServer({ port: 0 });
    servers.push(server);
    server.on("connection", (socket) => socket.once("message", (data: Buffer) => {
      joins.push(JSON.parse(data.toString()) as JoinMessage);
      answers[Math.min(joins.length, answers.length) - 1]!(socket);
    }));
    await new Promise((resolve) => server.once("listening", resolve));
    const live = createLiveBoard({ userId: "u", boardId: "b", url: `ws://localhost:${(server.address() as AddressInfo).port}`, getToken: () => "t", retryMs: { first: 10, longest: 20 } });
    return { live, joins };
  }
  function boardOf(changes: Changes) {
    const doc = new Y.Doc();
    const history = createHistory(doc);
    history.edit(changes, {});
    return { doc, edit: (more: Changes) => history.edit(more, {}), all: () => Y.encodeStateAsUpdate(doc) };
  }
  const joined = (doc: Y.Doc, zipped?: true): string =>
    JSON.stringify({ type: "joined", role: "EDITOR", vector: toBase64(Y.encodeStateVector(doc)), restored: null, zipped } satisfies ServerMessage);

  it("what arrives right behind it waits its turn", async () => {
    const board = boardOf(notes(1000));
    const { live, joins } = await answering((socket) => {
      socket.send(joined(board.doc, true));
      socket.send(gzipSync(board.all()));
      const before = Y.encodeStateVector(board.doc);
      board.edit({ n0: { x: 9 }, extra: note("extra") });
      socket.send(Y.encodeStateAsUpdate(board.doc, before));
      socket.send(JSON.stringify({ type: "role", role: "VIEWER" }));
    });
    /** What was shown each time. The board must never appear in part. */
    const sizes: number[] = [];
    live.onObjects((objects) => sizes.push(Object.keys(objects).length));
    await expect.poll(() => live.state.getState().role).toBe("VIEWER");
    expect(joins[0]!.unzips).toBe(true);
    expect(sizes).toEqual([1000, 1001]);
    expect(live.shared.objects()).toEqual(readObjects(board.doc));
    expect(live.state.getState()).toMatchObject({ loaded: true, connected: true, editable: false, unsaved: false });
    live.close();
  });

  it("a damaged one is never shown: it connects again and gets the board", async () => {
    const board = boardOf(notes(50));
    const { live, joins } = await answering(
      (socket) => {
        socket.send(joined(board.doc, true));
        socket.send(gzipSync(board.all()).subarray(0, 100));
      },
      (socket) => {
        socket.send(joined(board.doc));
        socket.send(board.all());
      },
    );
    const sizes: number[] = [];
    live.onObjects((objects) => sizes.push(Object.keys(objects).length));
    await expect.poll(() => live.state.getState().connected).toBe(true);
    expect(joins).toHaveLength(2);
    expect(sizes).toEqual([50]);
    live.close();
  });

  it("closing the board while it is being unpacked shows nothing any more", async () => {
    const board = boardOf(notes(1000));
    const { live } = await answering((socket) => {
      socket.send(joined(board.doc, true));
      socket.send(gzipSync(board.all()));
    });
    // Close it at the very moment unpacking begins.
    const Real = globalThis.DecompressionStream;
    let begun = false;
    vi.stubGlobal("DecompressionStream", class extends Real {
      constructor(format: CompressionFormat) {
        super(format);
        begun = true;
        live.close();
      }
    });
    let shown = 0;
    live.onObjects(() => shown++);
    await expect.poll(() => begun).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(shown).toBe(0);
    expect(live.state.getState()).toMatchObject({ loaded: false, connected: false });
  });

  it("the first edit after the first delivery is sent", async () => {
    const board = boardOf(notes(5));
    const received: Uint8Array[] = [];
    const { live } = await answering((socket) => {
      socket.send(joined(board.doc));
      socket.send(board.all());
      socket.on("message", (data: Buffer) => received.push(data));
    });
    await expect.poll(() => live.state.getState().loaded).toBe(true);
    live.shared.edit({ mine: note("mine") }, { extend: false });
    expect(live.state.getState().unsaved).toBe(true);
    await expect.poll(() => received.length).toBe(1);
    Y.applyUpdate(board.doc, received[0]!);
    expect(readObjects(board.doc)).toMatchObject({ mine: note("mine") });
    live.close();
  });
});

describe("whose token it is", () => {
  it("reads the user from a real token, and nothing from anything else", async () => {
    const token = await new SignJWT({ name: "Jürgen ✓ ???>>>" }).setProtectedHeader({ alg: "HS256" }).setSubject("user-1").sign(new TextEncoder().encode("x".repeat(32)));
    expect(userIdOf(token)).toBe("user-1");
    for (const wrong of ["", "x", "a.b.c", `a.${btoa("{}")}.c`, `a.${btoa('{"sub":5}')}.c`, `a.${btoa("null")}.c`]) expect(userIdOf(wrong)).toBeNull();
  });
});
