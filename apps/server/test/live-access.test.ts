import { randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startApi, testSecret, testUrl, type TestApi } from "./helpers.ts";
import { lockBoardAccess } from "../src/access.ts";
import { boardInDatabase, closeCode, connected, liveUrl, note, openTab, savedRows, setupBoard } from "./live-helpers.ts";

let api: TestApi;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());

describe("getting in", () => {
  const joinWith = (token: string, boardId: string) => JSON.stringify({ type: "join", token, boardId, vector: "AA==" });

  it("refuses other paths and other websites before a connection is made", async () => {
    const attempt = (url: string, origin?: string) =>
      new Promise((resolve) => {
        const socket = new WebSocket(url, { origin });
        socket.on("open", () => (socket.close(), resolve("open")));
        socket.on("unexpected-response", (_req, res) => resolve(res.statusCode));
        socket.on("error", () => {});
      });
    expect(await attempt(`${liveUrl(api)}/other`)).toBe(404);
    expect(await attempt(liveUrl(api), "http://evil.test")).toBe(403);
    expect(await attempt(liveUrl(api), "http://web.test")).toBe("open");
  });

  it("refuses bad tokens, strangers, unknown boards and nonsense", async () => {
    const { boardId, outsider, editor } = await setupBoard(api);
    expect(await closeCode(api, joinWith("nonsense", boardId))).toBe(4401);
    expect(await closeCode(api, joinWith(`${editor.token}x`, boardId))).toBe(4401);
    expect(await closeCode(api, joinWith(outsider.token, boardId))).toBe(4404);
    expect(await closeCode(api, joinWith(editor.token, randomUUID()))).toBe(4404);
    expect(await closeCode(api, joinWith(editor.token, "not-an-id"))).toBe(4400);
    expect(await closeCode(api, "{bad")).toBe(4400);
    expect(await closeCode(api, new Uint8Array([0, 0]))).toBe(4400);
    expect(await closeCode(api, JSON.stringify({ type: "join", token: editor.token, boardId, vector: "/////w==" }))).toBe(4400);
    // An edit straight after the join message, without waiting to be let in.
    expect(await closeCode(api, joinWith(editor.token, boardId), new Uint8Array([0, 0]))).toBe(4400);
  });

  it("disconnects someone who never says who they are, or whose sign-in expires", async () => {
    const strict = await startApi(testUrl, 10_000, { joinTimeoutMs: 100, checkEveryMs: 200 });
    try {
      expect(await closeCode(strict)).toBe(4401);
      const { boardId, editor } = await setupBoard(strict);
      const token = await new SignJWT({ ver: 0 })
        .setProtectedHeader({ alg: "HS256" })
        .setSubject(editor.id)
        .setExpirationTime(Math.floor(Date.now() / 1000) + 2)
        .sign(new TextEncoder().encode(testSecret));
      const tab = await connected(strict, boardId, { token });
      await tab.isClosed(4401);
    } finally {
      await strict.stop();
    }
  });
});

describe("roles", () => {
  it.each(["owner", "editor"] as const)("saves and shares edits by the %s", async (who) => {
    const t = await setupBoard(api);
    const [author, reader] = await Promise.all([connected(api, t.boardId, t[who]), connected(api, t.boardId, t.viewer)]);
    author.edit({ n: note("n") });
    await author.allSaved();
    await reader.shows({ n: note("n") });
    expect(await boardInDatabase(api, t.boardId)).toEqual({ n: note("n") });
  });

  it.each(["viewer", "commenter"] as const)("lets the %s read, but refuses their edits", async (who) => {
    const t = await setupBoard(api);
    const editor = await connected(api, t.boardId, t.editor);
    editor.edit({ n: note("n", { text: "original" }) });
    await editor.allSaved();
    const reader = await connected(api, t.boardId, t[who]);
    await reader.shows(editor.objects);
    const rows = await savedRows(api, t.boardId);

    reader.edit({ n: { color: "pink" }, mine: note("mine") });
    reader.edit({ n: null });
    await reader.isClosed(4403);
    expect(reader.saved).toBe(0);
    expect(await savedRows(api, t.boardId)).toBe(rows);
    // The editor hears nothing of it, also not by the time something later has gone round.
    editor.edit({ later: note("later") });
    await editor.allSaved();
    expect(editor.objects).toEqual({ n: note("n", { text: "original" }), later: note("later") });
    expect(await boardInDatabase(api, t.boardId)).toEqual(editor.objects);
  });
});

describe("access that changes while connected", () => {
  it("editor becomes viewer: keeps reading, and can't edit from that moment on", async () => {
    const t = await setupBoard(api);
    const [owner, asha] = await Promise.all([connected(api, t.boardId, t.owner), connected(api, t.boardId, t.editor)]);
    await t.setRole(t.editor, "VIEWER");
    await expect.poll(() => asha.role).toBe("VIEWER");
    owner.edit({ n: note("n") });
    await asha.shows({ n: note("n") });
    asha.edit({ n: null });
    await asha.isClosed(4403);
    expect(await boardInDatabase(api, t.boardId)).toEqual({ n: note("n") });
  });

  it("viewer becomes editor: can edit without reconnecting", async () => {
    const t = await setupBoard(api);
    const vik = await connected(api, t.boardId, t.viewer);
    await t.setRole(t.viewer, "EDITOR");
    await expect.poll(() => vik.role).toBe("EDITOR");
    vik.edit({ n: note("n") });
    await vik.allSaved();
    expect(await boardInDatabase(api, t.boardId)).toEqual({ n: note("n") });
  });

  it.each([
    ["removed from the board", "DELETE", (t: Awaited<ReturnType<typeof setupBoard>>) => `/boards/${t.boardId}/members/${t.editor.id}`],
    ["on a board that is deleted", "DELETE", (t: Awaited<ReturnType<typeof setupBoard>>) => `/boards/${t.boardId}`],
    ["in a workspace that is deleted", "DELETE", (t: Awaited<ReturnType<typeof setupBoard>>) => `/workspaces/${t.workspaceId}`],
  ])("someone %s is disconnected and gets nothing more", async (_what, method, path) => {
    const t = await setupBoard(api);
    const [owner, asha] = await Promise.all([connected(api, t.boardId, t.owner), connected(api, t.boardId, t.editor)]);
    expect((await api.call(method, path(t), t.owner.token)).status).toBe(204);
    // No waiting in between: once the request is answered, the change is in force. Asha does nothing.
    owner.edit({ secret: note("secret") });
    await asha.isClosed(4404);
    expect(asha.objects.secret).toBeUndefined();
    await expect(asha.connect(api)).rejects.toThrow("4404");
  });

  it("someone removed from the workspace is disconnected from its boards", async () => {
    const t = await setupBoard(api);
    const add = { email: t.outsider.email, role: "EDITOR" };
    await api.call("POST", `/workspaces/${t.workspaceId}/members`, t.owner.token, add);
    const omar = await connected(api, t.boardId, t.outsider);
    expect(omar.role).toBe("EDITOR");
    const member = `/workspaces/${t.workspaceId}/members/${t.outsider.id}`;
    await api.call("PATCH", member, t.owner.token, { role: "COMMENTER" });
    await expect.poll(() => omar.role).toBe("COMMENTER");
    await api.call("DELETE", member, t.owner.token);
    await omar.isClosed(4404);
  });

  it("changing the password ends that person's connections only", async () => {
    const t = await setupBoard(api);
    const [owner, asha] = await Promise.all([connected(api, t.boardId, t.owner), connected(api, t.boardId, t.editor)]);
    const change = { currentPassword: "correct horse", newPassword: "battery staple" };
    const { body } = await api.call("POST", "/me/password", t.editor.token, change);
    await asha.isClosed(4401);
    await expect(asha.connect(api)).rejects.toThrow("4401");
    expect((await connected(api, t.boardId, { token: body.token })).role).toBe("EDITOR");
    expect(owner.closedWith).toBeUndefined();
  });

  it("asks the database for every edit, so a change it was never told about counts too", async () => {
    const t = await setupBoard(api);
    const asha = await connected(api, t.boardId, t.editor);
    await api.db.boardMember.updateMany({ where: { userId: t.editor.id }, data: { role: "VIEWER" } });
    expect(asha.role).toBe("EDITOR");
    asha.edit({ n: note("n") });
    await asha.isClosed(4403);
    expect(await savedRows(api, t.boardId)).toBe(0);
  });

  it("also finds such changes by itself after a while", async () => {
    const watchful = await startApi(testUrl, 10_000, { checkEveryMs: 100 });
    try {
      const t = await setupBoard(watchful);
      const vik = await connected(watchful, t.boardId, t.viewer);
      await watchful.db.boardMember.deleteMany({ where: { userId: t.viewer.id } });
      await vik.isClosed(4404);
    } finally {
      await watchful.stop();
    }
  });

  it.each<[string, string, (t: Awaited<ReturnType<typeof setupBoard>>) => string, unknown?]>([
    ["a role change", "PATCH", (t) => `/boards/${t.boardId}/members/${t.editor.id}`, { role: "VIEWER" }],
    ["a removal", "DELETE", (t) => `/boards/${t.boardId}/members/${t.editor.id}`],
    ["deleting the board", "DELETE", (t) => `/boards/${t.boardId}`],
    ["deleting the workspace", "DELETE", (t) => `/workspaces/${t.workspaceId}`],
  ])("makes %s wait for an edit that is just being saved", async (_what, method, path, body) => {
    const t = await setupBoard(api);
    let answered = false;
    let request!: Promise<{ status: number }>;
    await api.db.$transaction(async (tx) => {
      expect((await lockBoardAccess(tx, t.boardId, [t.editor.id])).get(t.editor.id)?.role).toBe("EDITOR");
      request = api.call(method, path(t), t.owner.token, body).finally(() => (answered = true));
      await new Promise((done) => setTimeout(done, 250));
      expect(answered).toBe(false);
      // The insert must not deadlock with the change that is waiting.
      await tx.boardUpdate.create({ data: { boardId: t.boardId, data: new Uint8Array([0, 0]) } });
    });
    expect((await request).status).toBe(204);
  });

  it("saves nothing after a role change, however many edits are under way", async () => {
    const t = await setupBoard(api);
    const asha = await connected(api, t.boardId, t.editor);
    let typing = true;
    const typist = (async () => {
      for (let i = 0; typing; i++) {
        asha.edit({ [`n${i}`]: note(`n${i}`) });
        await new Promise((done) => setTimeout(done, 1));
      }
    })();
    await expect.poll(() => asha.saved).toBeGreaterThan(5);
    await t.setRole(t.editor, "VIEWER");
    const rows = await savedRows(api, t.boardId);
    await asha.isClosed(4403);
    typing = false;
    await typist;
    expect(await savedRows(api, t.boardId)).toBe(rows);
    // Everything that was confirmed is there. An edit makes more than one update, so compare rows.
    expect(rows).toBeGreaterThanOrEqual(asha.saved);
  });
});

it("lets one person use several tabs, each with its own undo", async () => {
  const t = await setupBoard(api);
  const [one, two] = await Promise.all([connected(api, t.boardId, t.editor), connected(api, t.boardId, t.editor)]);
  one.edit({ a: note("a") });
  two.edit({ b: note("b") });
  await two.shows({ a: note("a"), b: note("b") });
  one.history.undo();
  await two.shows({ b: note("b") });
  await one.disconnect();
  two.edit({ c: note("c") });
  await two.allSaved();
  const later = openTab(t.boardId, t.editor.token);
  await later.connect(api);
  await later.shows({ b: note("b"), c: note("c") });
});
