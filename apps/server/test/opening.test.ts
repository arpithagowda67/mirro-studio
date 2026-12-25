import { gunzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import * as Y from "yjs";
import { CLOSE, readObjects, type ServerMessage } from "@mirro/board";
import { startApi, testUrl, type TestApi } from "./helpers.ts";
import { boardInDatabase, closeCode, connected, liveUrl, note, setupBoard } from "./live-helpers.ts";

// Opening a board: its details and the live connection are asked for at the same moment. The details
// make the server load the board, so that it is ready when the slower live connection is there.

const start = () => startApi(testUrl, undefined, { syncEveryMs: 600_000 });

let api: TestApi;
/** Has nothing in memory about the board of each test. */
let fresh: TestApi;
let t: Awaited<ReturnType<typeof setupBoard>>;
beforeAll(async () => {
  [api, fresh] = await Promise.all([start(), start()]);
});
afterAll(() => Promise.all([api.stop(), fresh.stop()]));
beforeEach(async () => {
  t = await setupBoard(api);
});
afterEach(() => vi.restoreAllMocks());

const details = (user: { token: string }) => fresh.call("GET", `/boards/${t.boardId}`, user.token);
/** Every time the fresh server loads a board as a whole. */
const loads = () => vi.spyOn(fresh.db.boardUpdate, "findMany");

/** Joins like the web app, and resolves with the first two messages. */
function joinRaw(user: { token: string }, extra: object) {
  return new Promise<{ joined: Extract<ServerMessage, { type: "joined" }>; board: Buffer }>((resolve, reject) => {
    const socket = new WebSocket(liveUrl(fresh));
    let joined: Extract<ServerMessage, { type: "joined" }>;
    socket.on("open", () => socket.send(JSON.stringify({ type: "join", token: user.token, boardId: t.boardId, vector: "AA==", hearsRestores: true, ...extra })));
    socket.on("message", (data: Buffer, isBinary) => {
      if (isBinary) {
        resolve({ joined, board: data });
        socket.close();
      } else {
        const message = JSON.parse(data.toString()) as ServerMessage;
        if (message.type === "joined") joined = message;
      }
    });
    socket.on("error", reject);
    socket.on("close", (code) => reject(new Error(`Closed with ${code}`)));
  });
}
const objectsIn = (update: Uint8Array) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, update);
  return readObjects(doc);
};
async function fill(count: number) {
  const asha = await connected(api, t.boardId, t.editor);
  asha.edit(Object.fromEntries(Array.from({ length: count }, (_, i) => [`n${i}`, note(`n${i}`, { z: i, text: `Note ${i}` })])));
  await asha.allSaved();
  return asha;
}

describe("loading in advance", () => {
  it("asking for the details loads the board once, and joining uses that", async () => {
    const asha = await fill(3);
    const loading = loads();
    expect((await details(t.viewer)).status).toBe(200);
    await expect.poll(() => loading.mock.calls.length).toBe(1);
    await (await connected(fresh, t.boardId, t.viewer)).shows(asha.objects);
    await (await connected(fresh, t.boardId, t.editor)).shows(asha.objects);
    expect(loading).toHaveBeenCalledTimes(1);
  });

  it("never for someone without access, who still can't join afterwards", async () => {
    await fill(1);
    const loading = loads();
    expect((await details(t.outsider)).status).toBe(404);
    expect((await fresh.call("GET", `/boards/${t.boardId}`)).status).toBe(401);
    expect(loading).not.toHaveBeenCalled();
    await details(t.owner);
    await expect.poll(() => loading.mock.calls.length).toBe(1);
    const join = (token: string) => JSON.stringify({ type: "join", token, boardId: t.boardId, vector: "AA==", unzips: true });
    expect(await closeCode(fresh, join(t.outsider.token))).toBe(CLOSE.noAccess);
    expect(await closeCode(fresh, join("not a token"))).toBe(CLOSE.signedOut);
  });

  it("edits saved elsewhere between loading and joining are there when joining", async () => {
    const asha = await fill(1);
    const loading = loads();
    await details(t.viewer);
    await expect.poll(() => loading.mock.calls.length).toBe(1);
    asha.edit({ later: note("later"), n0: { x: 77 } });
    await asha.allSaved();
    const { board } = await joinRaw(t.viewer, { unzips: true });
    expect(objectsIn(board)).toEqual(await boardInDatabase(api, t.boardId));
    expect(objectsIn(board)).toMatchObject({ later: note("later"), n0: { x: 77 } });
  });

  it("access taken away after loading counts when joining", async () => {
    await fill(1);
    const loading = loads();
    await details(t.viewer);
    await expect.poll(() => loading.mock.calls.length).toBe(1);
    await api.db.boardMember.deleteMany({ where: { boardId: t.boardId, userId: t.viewer.id } });
    await expect(joinRaw(t.viewer, {})).rejects.toThrow(String(CLOSE.noAccess));
  });

  it("if it fails, the details still arrive and joining loads the board", async () => {
    const asha = await fill(2);
    const loading = loads().mockRejectedValueOnce(new Error("The database is away"));
    expect((await details(t.editor)).status).toBe(200);
    const olga = await connected(fresh, t.boardId, t.editor);
    await olga.shows(asha.objects);
    expect(loading).toHaveBeenCalledTimes(2);
    olga.edit({ more: note("more") });
    await olga.allSaved();
    expect(await boardInDatabase(api, t.boardId)).toEqual(olga.objects);
  });
});

describe("sending the board compressed", () => {
  it("only to a browser that can unpack it, and it is the same board", async () => {
    const asha = await fill(400);
    const plain = await joinRaw(t.viewer, {});
    expect(plain.joined.zipped).toBeUndefined();
    const zipped = await joinRaw(t.viewer, { unzips: true });
    expect(zipped.joined.zipped).toBe(true);
    expect(zipped.board.length).toBeLessThan(plain.board.length / 2);
    expect(gunzipSync(zipped.board).equals(plain.board)).toBe(true);
    expect(objectsIn(plain.board)).toEqual(asha.objects);
  });

  it("not when there is little to send", async () => {
    await fill(3);
    const { joined, board } = await joinRaw(t.viewer, { unzips: true });
    expect(joined.zipped).toBeUndefined();
    expect(Object.keys(objectsIn(board))).toHaveLength(3);
  });
});
