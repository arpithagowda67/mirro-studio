import { SignJWT } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { CLOSE, LIMITS, OBJECT_TYPES, readObjects } from "@mirro/board";
import { loadConfig } from "../src/config.ts";
import { startApi, testSecret, testUrl, type TestApi, type TestEnv } from "./helpers.ts";
import { boardInDatabase, change, connected, note, savedRows } from "./live-helpers.ts";

const start = (env: TestEnv = {}) => startApi(testUrl, undefined, undefined, { ENABLE_EVAL_API: "true", ...env });
const ROLES = ["owner", "editor", "commenter", "viewer"] as const;
type RoleName = (typeof ROLES)[number];

let api: TestApi;
beforeAll(async () => {
  api = await start();
});
afterAll(() => api.stop());

let boardId: string;
let tokens: Record<RoleName, string>;
beforeEach(async () => {
  const { status, body } = await api.call("POST", "/eval/session");
  expect(status).toBe(201);
  boardId = body.board_id;
  tokens = { owner: body.owner_token, editor: body.editor_token, commenter: body.commenter_token, viewer: body.viewer_token };
});

const sticky = { type: "sticky", x: 100, y: 120, w: 200, h: 100, text: "Example" };
const path = (id = "") => `/boards/${boardId}/objects${id && `/${id}`}`;
const list = async (server = api) => (await server.call("GET", path(), tokens.viewer)).body.objects as (typeof sticky & { id: string; z: number; color: string })[];
const create = async (body: object = sticky, token = tokens.editor) => {
  const res = await api.call("POST", path(), token, body);
  expect(res.status).toBe(201);
  return res.body.id as string;
};
const patch = (id: string, body: unknown, token = tokens.editor) => api.call("PATCH", path(id), token, body);
const tab = (role: RoleName) => connected(api, boardId, { token: tokens[role] });
const userId = async (role: RoleName) => (await api.call("GET", "/me", tokens[role])).body.user.id as string;

it("lets a web page on another address use these endpoints, and no others", async () => {
  const Origin = "http://tests.example";
  const allowed = async (path: string, init: RequestInit = {}) =>
    (await fetch(`${api.url}/api${path}`, { ...init, headers: { Origin, ...init.headers } })).headers.get("access-control-allow-origin");
  expect(await allowed("/eval/session", { method: "POST" })).toBe("*");
  const ask = { method: "OPTIONS", headers: { "Access-Control-Request-Method": "PATCH", "Access-Control-Request-Headers": "authorization,content-type" } };
  expect(await allowed(path("some-id"), ask)).toBe("*");
  for (const other of ["/health", "/me", `/boards/${boardId}`, `/boards/${boardId}/comments`]) expect(await allowed(other)).toBeNull();
});

describe("the test session", () => {
  it("answers with exactly the five fields, and each token has its role", async () => {
    const { body } = await api.call("POST", "/eval/session");
    expect(Object.keys(body).sort()).toEqual(["board_id", "commenter_token", "editor_token", "owner_token", "viewer_token"]);
    for (const role of ROLES) {
      const res = await api.call("GET", `/boards/${body.board_id}`, body[`${role}_token`]);
      expect(res.body.board.role).toBe(role.toUpperCase());
    }
    // Its people have nothing to do with those of another session.
    expect((await api.call("GET", path(), body.owner_token)).status).toBe(404);
  });

  it("nobody can sign in to these users with a password", async () => {
    const { email } = (await api.call("GET", "/me", tokens.owner)).body.user;
    for (const password of ["none", "x"]) {
      expect((await api.call("POST", "/auth/login", undefined, { email, password })).status).toBe(401);
    }
  });

  it("limits how many boards one address can create", async () => {
    const strict = await start({ EVAL_RATE_LIMIT: "2" });
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await strict.call("POST", "/eval/session")).status);
    // The limit is only for creating boards.
    const objects = await strict.call("GET", path(), tokens.viewer);
    await strict.stop();
    expect(statuses).toEqual([201, 201, 429, 429]);
    expect(objects.status).toBe(200);
  });
});

it.each([undefined, "", "false", "1", "TRUE", "yes"])("doesn't exist when the setting is %j", async (value) => {
  const off = await startApi(testUrl, undefined, undefined, value === undefined ? {} : { ENABLE_EVAL_API: value });
  const id = await create();
  const before = await savedRows(api, boardId);
  // Unknown addresses ask for a sign-in first, so this is what any made-up address answers.
  expect((await off.call("POST", "/eval/session")).status).toBe(401);
  expect((await off.call("POST", "/eval/session", tokens.owner)).status).toBe(404);
  expect((await off.call("GET", path(), tokens.owner)).status).toBe(404);
  expect((await off.call("POST", path(), tokens.owner, sticky)).status).toBe(404);
  expect((await off.call("PATCH", path(id), tokens.owner, { x: 1 })).status).toBe(404);
  await off.stop();
  expect(await savedRows(api, boardId)).toBe(before);
});

it("refuses a rate limit that makes no sense", () => {
  const env = { DATABASE_URL: "x", JWT_SECRET: "x".repeat(32) };
  expect(loadConfig(env)).toMatchObject({ ENABLE_EVAL_API: false, EVAL_RATE_LIMIT: 300 });
  expect(() => loadConfig({ ...env, EVAL_RATE_LIMIT: "0" })).toThrow("EVAL_RATE_LIMIT");
  for (const blank of ["", "  "]) expect(loadConfig({ ...env, EVAL_RATE_LIMIT: blank }).EVAL_RATE_LIMIT).toBe(300);
  expect(loadConfig({ ...env, EVAL_RATE_LIMIT: "25" }).EVAL_RATE_LIMIT).toBe(25);
  for (const wrong of ["-1", "2.5", "many", "300 per hour"]) {
    expect(() => loadConfig({ ...env, EVAL_RATE_LIMIT: wrong }), wrong).toThrow("EVAL_RATE_LIMIT");
  }
});

it("starts and limits with a rate limit that was left empty", async () => {
  const server = await start({ EVAL_RATE_LIMIT: "" });
  const res = await fetch(`${server.url}/api/eval/session`, { method: "POST" });
  await server.stop();
  expect([res.status, res.headers.get("ratelimit-limit")]).toEqual([201, "300"]);
});

describe("roles and tokens", () => {
  it.each([["owner", 201, 200], ["editor", 201, 200], ["commenter", 403, 403], ["viewer", 403, 403]] as const)(
    "%s: may read; creating answers %i and changing %i",
    async (role, created, changed) => {
      const id = await create();
      expect((await api.call("GET", path(), tokens[role])).body.objects).toHaveLength(1);
      expect((await api.call("POST", path(), tokens[role], sticky)).status).toBe(created);
      expect((await patch(id, { x: 7 }, tokens[role])).status).toBe(changed);
      const objects = await list();
      expect(objects).toHaveLength(created === 201 ? 2 : 1);
      expect(objects.find((o) => o.id === id)!.x).toBe(changed === 200 ? 7 : 100);
    },
  );

  it("answers 401 without a valid token, and 404 for a board that isn't yours", async () => {
    const id = await create();
    for (const token of [undefined, "nonsense", `${tokens.owner}x`]) {
      expect((await api.call("GET", path(), token)).status).toBe(401);
      expect((await api.call("POST", path(), token, sticky)).status).toBe(401);
      expect((await patch(id, { x: 1 }, token ?? "")).status).toBe(401);
    }
    const stranger = await api.register();
    expect((await api.call("GET", path(), stranger.token)).status).toBe(404);
    expect((await api.call("POST", path(), stranger.token, sticky)).status).toBe(404);
    expect((await patch(id, { x: 1 }, stranger.token)).status).toBe(404);
    expect((await api.call("GET", "/boards/nonsense/objects", tokens.owner)).status).toBe(404);
  });

  it("follows a change of role between two requests", async () => {
    const id = await create();
    const editor = await userId("editor");
    const setRole = (role: string) => api.call("PATCH", `/boards/${boardId}/members/${editor}`, tokens.owner, { role });
    expect((await setRole("VIEWER")).status).toBeLessThan(300);
    expect((await patch(id, { x: 1 })).status).toBe(403);
    expect((await api.call("POST", path(), tokens.editor, sticky)).status).toBe(403);
    await setRole("EDITOR");
    expect((await patch(id, { x: 2 })).status).toBe(200);
    await api.call("DELETE", `/boards/${boardId}/members/${editor}`, tokens.owner);
    expect((await patch(id, { x: 3 })).status).toBe(404);
    expect((await list())[0]!.x).toBe(2);
  });

  it("checks the role again when saving, so a request that waited can't slip through", async () => {
    const id = await create();
    const editor = await userId("editor");
    let release!: () => void;
    // Holds the board's queue: the edit passes the first check, then waits while the role is lowered.
    const real = api.db.$transaction.bind(api.db) as (...args: unknown[]) => Promise<unknown>;
    const held = new Promise<void>((resolve) => (release = resolve));
    const spy = vi.spyOn(api.db, "$transaction").mockImplementationOnce((async (...args: unknown[]) => {
      await held;
      return real(...args);
    }) as never);
    const waiting = patch(id, { x: 999 });
    await expect.poll(() => spy.mock.calls.length).toBe(1);
    await api.db.boardMember.update({ where: { boardId_userId: { boardId, userId: editor } }, data: { role: "VIEWER" } });
    release();
    expect((await waiting).status).toBe(403);
    spy.mockRestore();
    expect((await list())[0]!.x).toBe(100);
  });

  describe("a GET that waits for its turn on the board", () => {
    /** Sends a GET with `token` and has it wait behind an edit while `meanwhile` happens. */
    async function getWhile(token: string, meanwhile: () => Promise<unknown>) {
      await create();
      const real = api.db.$transaction.bind(api.db) as (...args: unknown[]) => Promise<unknown>;
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      const saving = vi.spyOn(api.db, "$transaction").mockImplementationOnce((async (...args: unknown[]) => {
        await held;
        return real(...args);
      }) as never);
      const checking = vi.spyOn(api.db.board, "findUnique");
      try {
        const edit = api.call("POST", path(), tokens.owner, sticky);
        await expect.poll(() => saving.mock.calls.length).toBe(1);
        const before = checking.mock.calls.length;
        let answered = false;
        const waiting = api.call("GET", path(), token).finally(() => (answered = true));
        // It has passed the first check, and now it is in the queue.
        await expect.poll(() => checking.mock.calls.length).toBe(before + 1);
        await checking.mock.results.at(-1)!.value;
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(answered).toBe(false);
        await meanwhile();
        release();
        await edit;
        return await waiting;
      } finally {
        release();
        saving.mockRestore();
        checking.mockRestore();
      }
    }
    const member = async (role: RoleName) => ({ boardId_userId: { boardId, userId: await userId(role) } });

    it("answers 404 without the objects if they are removed meanwhile", async () => {
      const where = await member("viewer");
      expect(await getWhile(tokens.viewer, () => api.db.boardMember.delete({ where }))).toEqual({
        status: 404, body: { error: "Board not found" },
      });
    });

    it("answers 401 if they are signed out meanwhile", async () => {
      const id = await userId("viewer");
      const res = await getWhile(tokens.viewer, () => api.db.user.update({ where: { id }, data: { tokenVersion: { increment: 1 } } }));
      expect(res).toEqual({ status: 401, body: { error: "Please sign in" } });
    });

    it("answers 401 if their token runs out meanwhile", async () => {
      const expires = Math.floor(Date.now() / 1000) + 3;
      const { tokenVersion } = await api.db.user.findUniqueOrThrow({ where: { id: await userId("viewer") } });
      const short = await new SignJWT({ ver: tokenVersion }).setProtectedHeader({ alg: "HS256" })
        .setSubject(await userId("viewer")).setExpirationTime(expires).sign(new TextEncoder().encode(testSecret));
      const res = await getWhile(short, () => new Promise((resolve) => setTimeout(resolve, expires * 1000 - Date.now() + 20)));
      expect(res).toEqual({ status: 401, body: { error: "Please sign in" } });
    });

    it("still answers someone who may now only look", async () => {
      const where = await member("editor");
      const res = await getWhile(tokens.editor, () => api.db.boardMember.update({ where, data: { role: "VIEWER" } }));
      expect(res.status).toBe(200);
      expect(res.body.objects).toHaveLength(2);
      expect((await api.call("POST", path(), tokens.editor, sticky)).status).toBe(403);
    });

    it("a refusal doesn't disturb the others on the board", async () => {
      const [asha, where] = [await tab("editor"), await member("viewer")];
      await getWhile(tokens.viewer, () => api.db.boardMember.delete({ where }));
      const id = await create();
      await expect.poll(() => asha.objects[id]).toBeDefined();
      expect(asha.closedWith).toBeUndefined();
    });
  });

  it("answers 404 after the board has been deleted", async () => {
    const id = await create();
    expect((await api.call("DELETE", `/boards/${boardId}`, tokens.owner)).status).toBe(204);
    expect((await api.call("GET", path(), tokens.owner)).status).toBe(404);
    expect((await patch(id, { x: 1 }, tokens.owner)).status).toBe(404);
  });
});

describe("creating and changing objects", () => {
  it.each(OBJECT_TYPES)("creates and returns a %s", async (type) => {
    const id = await create({ ...sticky, type });
    expect(await list()).toEqual([{ ...sticky, type, id, z: 1, color: expect.any(String) }]);
    expect((await boardInDatabase(api, boardId))[id]).toMatchObject({ ...sticky, type });
  });

  it("fills in what is left out", async () => {
    await create({ type: "frame" });
    expect((await list())[0]).toMatchObject({ x: 0, y: 0, w: 480, h: 320, text: "", color: "slate" });
  });

  it("lists frames first, because they are at the back", async () => {
    await create();
    await create({ ...sticky, type: "frame" });
    expect((await list()).map(({ type }) => type)).toEqual(["frame", "sticky"]);
  });

  it("changes only the fields that are given, and answers with the object", async () => {
    const id = await create();
    const [before] = await list();
    const res = await patch(id, { text: "Changed", x: -5.5 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ...before, text: "Changed", x: -5.5 });
    expect(await list()).toEqual([res.body]);
    expect((await patch(id, { w: 300, h: 50, y: 1, color: "pink", z: 9 })).body).toEqual({ ...res.body, w: 300, h: 50, y: 1, color: "pink", z: 9 });
  });

  it("an arrow may point backwards", async () => {
    const id = await create({ ...sticky, type: "connector", w: -80, h: 0 });
    expect((await patch(id, { w: 0, h: -40 })).body).toMatchObject({ w: 0, h: -40 });
    expect((await patch(id, { h: 0 })).status).toBe(400);
  });

  it.each([
    ["no type", {}], ["an unknown type", { ...sticky, type: "hologram" }], ["text as a number", { ...sticky, text: 5 }],
    ["a position as text", { ...sticky, x: "100" }], ["an empty position", { ...sticky, x: null }], ["an absurd position", { ...sticky, y: 1e300 }],
    ["no width", { ...sticky, w: 0 }], ["a negative height", { ...sticky, h: -1 }], ["an unknown colour", { ...sticky, color: "red" }],
    ["text that is far too long", { ...sticky, text: "x".repeat(50_001) }], ["a list", []], ["nothing", undefined],
  ])("refuses to create with %s", async (_what, body) => {
    expect((await api.call("POST", path(), tokens.editor, body)).status).toBe(400);
    expect(await list()).toEqual([]);
  });

  it.each([["nothing", {}], ["only unknown fields", { hiddenBy: "1", id: "x" }], ["another type", { type: "rect", x: 1 }], ["no height", { h: 0 }], ["a bad position", { x: "1" }]])(
    "refuses to change %s",
    async (_what, body) => {
      const id = await create();
      const before = await list();
      expect((await patch(id, body)).status).toBe(400);
      expect(await list()).toEqual(before);
    },
  );

  it("answers 404 for an object that isn't there, and saves nothing", async () => {
    await create();
    const rows = await savedRows(api, boardId);
    for (const id of ["nonsense", "__proto__", crypto.randomUUID()]) expect((await patch(id, { x: 1 })).status).toBe(404);
    expect(await savedRows(api, boardId)).toBe(rows);
  });

  it("refuses broken JSON", async () => {
    const res = await fetch(`${api.url}/api${path()}`, {
      method: "POST", body: "{", headers: { Authorization: `Bearer ${tokens.editor}`, "Content-Type": "application/json" },
    });
    expect(res.status).toBe(400);
  });
});

describe("stacking", () => {
  const MAX = 1_000_000;

  it("takes z up to the limit, and new objects still go above it", async () => {
    const top = await create({ ...sticky, z: MAX });
    const bottom = await create({ ...sticky, z: -MAX });
    const [next, last] = [await create(), await create()];
    expect((await list()).map(({ id, z }) => [id, z])).toEqual([[bottom, -MAX], [top, MAX], [next, MAX + 1], [last, MAX + 2]]);
    // Sending back what GET answered is fine, although this z is above the limit.
    expect((await patch(last, { x: 5, z: MAX + 2 })).body).toMatchObject({ x: 5, z: MAX + 2 });
    expect((await patch(next, { z: MAX + 2 })).status).toBe(400);
  });

  it("refuses more, saves nothing of it, and the board goes on as before", async () => {
    const id = await create();
    const asha = await tab("editor");
    const [before, rows] = [await list(), await savedRows(api, boardId)];
    for (const z of [MAX + 1, -MAX - 1, LIMITS.coordinate, 1e300]) {
      expect((await api.call("POST", path(), tokens.editor, { ...sticky, z })).status).toBe(400);
      expect((await patch(id, { x: 9, z })).status).toBe(400);
    }
    expect([await list(), await savedRows(api, boardId)]).toEqual([before, rows]);
    expect(asha.closedWith).toBeUndefined();
    const next = await create();
    await expect.poll(() => asha.objects[next]?.z).toBe(before[0]!.z + 1);
    asha.edit({ [id]: { x: 33 } });
    await asha.allSaved();
    expect((await list())[0]).toMatchObject({ id, x: 33 });
  });

  it("nobody can block a board with an object at the very top, not even with a program of their own", async () => {
    const asha = await tab("editor");
    asha.edit({ top: note("top", { z: LIMITS.coordinate }) });
    await asha.allSaved();
    const ids = await Promise.all([create(), create()]);
    expect((await list()).filter(({ id }) => ids.includes(id)).map(({ z }) => z)).toEqual([LIMITS.coordinate, LIMITS.coordinate]);
    // Once it is deleted, the numbers it used up don't matter any more.
    asha.edit({ top: null, [ids[0]!]: null, [ids[1]!]: null });
    await asha.allSaved();
    const id = await create();
    expect((await list()).map((o) => [o.id, o.z])).toEqual([[id, 1]]);
  });
});

describe("text", () => {
  /** What the API, a browser, someone who joins now, and the database have, which has to be one and the same. */
  async function everywhere(id: string) {
    const newcomer = await tab("viewer");
    const texts = [(await list()).find((o) => o.id === id)!.text, newcomer.text(id), (await boardInDatabase(api, boardId))[id]!.text];
    await newcomer.disconnect();
    expect(new Set(texts).size, JSON.stringify(texts)).toBe(1);
    return texts[0];
  }

  it.each([
    ["the first half of an emoji", "a\ud83db", "a\ufffdb"], ["the second half", "\ude00b", "\ufffdb"],
    ["halves in the wrong order", "\ude00\ud83d", "\ufffd\ufffd"], ["a half before a whole one", "\ud83d😀", "\ufffd😀"],
    ["a half at the end", "note \ud83d", "note \ufffd"],
  ])("repairs %s, the same everywhere", async (_what, broken, repaired) => {
    const asha = await tab("editor");
    const id = await create({ ...sticky, text: broken });
    await expect.poll(() => asha.text(id)).toBe(repaired);
    expect(await everywhere(id)).toBe(repaired);
    const other = await create({ ...sticky, text: "whole 😀" });
    expect((await patch(other, { text: `${broken}!` })).body.text).toBe(`${repaired}!`);
    await expect.poll(() => asha.text(other)).toBe(`${repaired}!`);
    expect(await everywhere(other)).toBe(`${repaired}!`);
  });

  it.each([
    "😀👍🏽 👩‍👩‍👧‍👦 🇮🇳 𝒳", "ನಮಸ್ಕಾರ नमस्ते வணக்கம்", "你好 日本語 한국어 𠮷", "مرحبا שלום", "Zoë cafe\u0301 café", "\ufeffmark \ufffd\n\ttab \u0000 end ",
  ])("leaves %j exactly as it is", async (text) => {
    const id = await create({ ...sticky, text });
    expect(await everywhere(id)).toBe(text);
    // From one emoji to another that shares its first half.
    await patch(id, { text: "😀" });
    expect((await patch(id, { text: `😁${text}` })).body.text).toBe(`😁${text}`);
    expect(await everywhere(id)).toBe(`😁${text}`);
  });

  it("the server's own document is byte for byte what is saved, also when typing goes on after a repair", async () => {
    const asha = await tab("editor");
    const id = await create({ ...sticky, text: "a\ud83db" });
    await expect.poll(() => asha.text(id)).toBe("a\ufffdb");
    asha.type(id, "a\ufffdb and 😀");
    await asha.allSaved();
    expect(await everywhere(id)).toBe("a\ufffdb and 😀");
    expect(readObjects(asha.doc)).toEqual(await boardInDatabase(api, boardId));
  });
});

describe("many requests at once", () => {
  it("creates every object exactly once", async () => {
    const asha = await tab("editor");
    const ids = await Promise.all(Array.from({ length: 200 }, (_, i) => create({ ...sticky, x: i }, i % 2 ? tokens.owner : tokens.editor)));
    const objects = await list();
    expect(new Set(ids).size).toBe(200);
    expect(objects.map(({ id }) => id).sort()).toEqual([...ids].sort());
    // Each new object is above all the earlier ones.
    expect(objects.map(({ z }) => z)).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
    await asha.shows(await boardInDatabase(api, boardId));
    expect(Object.keys(asha.objects)).toHaveLength(200);
  });

  it("changes to different fields of one object all survive", async () => {
    const id = await create();
    const changes = [{ x: 1 }, { y: 2 }, { w: 333 }, { h: 444 }, { text: "five" }, { color: "pink" }, { z: 77 }];
    for (let round = 0; round < 5; round++) {
      const answers = await Promise.all(changes.map((body, i) => patch(id, body, i % 2 ? tokens.owner : tokens.editor)));
      expect(answers.map(({ status }) => status)).toEqual(changes.map(() => 200));
      expect(await list()).toEqual([Object.assign({ id, type: "sticky" }, ...changes)]);
      await patch(id, { x: 0, y: 0, w: 1, h: 1, text: "", color: "blue", z: 1 });
    }
  });

  it("changes to the same field: one of them wins, the same for everyone", async () => {
    const id = await create();
    const [asha, olga] = [await tab("editor"), await tab("owner")];
    const answers = await Promise.all(Array.from({ length: 60 }, (_, i) => patch(id, { x: i, y: -i }, i % 2 ? tokens.owner : tokens.editor)));
    expect(answers.every(({ status, body }, i) => status === 200 && body.x === i && body.y === -i)).toBe(true);
    const [object] = await list();
    // Both halves of the position are from the same request.
    expect(object!.y).toBe(-object!.x);
    for (const person of [asha, olga]) await expect.poll(() => person.objects[id]).toMatchObject({ x: object!.x, y: object!.y });
  });

  it("requests and people on the canvas don't overwrite each other", async () => {
    const id = await create({ ...sticky, text: "" });
    const [asha, olga] = [await tab("editor"), await tab("owner")];
    const ids: string[] = [];
    await Promise.all([
      ...Array.from({ length: 40 }, async (_, i) => ids.push(await create({ ...sticky, x: i }))),
      ...Array.from({ length: 40 }, (_, i) => patch(id, { x: i })),
      (async () => {
        for (let i = 0; i < 40; i++) {
          asha.edit({ [`a${i}`]: note(`a${i}`) });
          olga.type(id, `${olga.text(id)}<${i}>`);
          await new Promise((done) => setTimeout(done, 3));
        }
      })(),
    ]);
    await Promise.all([asha.allSaved(), olga.allSaved()]);
    const stored = await boardInDatabase(api, boardId);
    expect(Object.keys(stored).sort()).toEqual([id, ...ids, ...Array.from({ length: 40 }, (_, i) => `a${i}`)].sort());
    expect(stored[id]!.text).toBe(Array.from({ length: 40 }, (_, i) => `<${i}>`).join(""));
    await asha.shows(stored);
    await olga.shows(stored);
  });
});

describe("connected browsers", () => {
  it("see changes live, whatever their role, and requests see theirs", async () => {
    const everyone = await Promise.all(ROLES.map(tab));
    const id = await create();
    for (const person of everyone) await expect.poll(() => person.objects[id]).toMatchObject(sticky);
    await patch(id, { text: "From the API" });
    for (const person of everyone) await expect.poll(() => person.text(id)).toBe("From the API");
    everyone[1]!.type(id, "From the canvas");
    await everyone[1]!.allSaved();
    expect((await list())[0]!.text).toBe("From the canvas");
  });

  it("their undo never touches what the API did, not even with the same user", async () => {
    const asha = await tab("editor");
    asha.edit({ mine: note("mine") });
    await asha.allSaved();
    const id = await create();
    await patch("mine", { color: "pink" });
    await expect.poll(() => asha.objects.mine?.color).toBe("pink");
    await expect.poll(() => asha.objects[id]).toBeDefined();
    // The API has worked on her note since, so undoing its creation gives way.
    expect(asha.history.undo().kept).toEqual(["mine"]);
    expect(asha.history.undo().status).toBe("empty");
    await asha.allSaved();
    expect((await list()).map((o) => o.id).sort()).toEqual([id, "mine"].sort());
  });

  it("a deleted object can't be changed or brought back, and only its deleter's undo returns it", async () => {
    const id = await create();
    const [asha, olga] = [await tab("editor"), await tab("owner")];
    asha.edit({ [id]: null });
    await asha.allSaved();
    const rows = await savedRows(api, boardId);
    // Not even with the deleter's own token.
    for (const token of [tokens.editor, tokens.owner]) expect((await patch(id, { text: "Back?" }, token)).status).toBe(404);
    const mark = { [`deletedBy:${asha.doc.clientID}`]: null, hiddenBy: "1", x: 3 };
    expect((await patch(id, mark, tokens.owner)).status).toBe(404);
    expect(await savedRows(api, boardId)).toBe(rows);
    expect(await list()).toEqual([]);
    olga.history.undo();
    expect(await list()).toEqual([]);
    asha.history.undo();
    await asha.allSaved();
    expect((await list())[0]).toMatchObject({ id, text: "Example" });
  });

  it("a deletion wins over requests at the same moment", async () => {
    const ids = await Promise.all(Array.from({ length: 10 }, () => create()));
    const asha = await tab("editor");
    const answers = Promise.all(ids.flatMap((id) => [patch(id, { x: 1 }, tokens.owner), patch(id, { text: "late" }, tokens.owner)]));
    asha.edit(Object.fromEntries(ids.map((id) => [id, null])));
    for (const { status } of await answers) expect([200, 404]).toContain(status);
    await asha.allSaved();
    expect(await list()).toEqual([]);
  });

  it("records each edit under the user of the token, in a session of its own", async () => {
    const asha = await tab("editor");
    asha.edit({ mine: note("mine") });
    await asha.allSaved();
    await create();
    await create(sticky, tokens.owner);
    const sessions = await api.db.boardSession.findMany({ where: { boardId } });
    const [editor, owner] = [await userId("editor"), await userId("owner")];
    expect(sessions.map((s) => s.userId).sort()).toEqual([editor, editor, owner].sort());
    // Nobody else can pose as that session, not even the owner of the board.
    const apiSession = sessions.find((s) => s.userId === editor && s.session !== String(asha.doc.clientID))!.session;
    const forger = await tab("owner");
    forger.send(change(forger, (doc) => doc.getMap<Y.Map<unknown>>("objects").get("mine")!.set(`deletedBy:${apiSession}`, true)));
    await forger.isClosed(CLOSE.forged);
    expect(await list()).toHaveLength(3);
  });
});

describe("failures", () => {
  /** Makes the next transactions fail, before or after they are really committed. */
  function failTransactions(times: number, when: "before" | "after") {
    const real = api.db.$transaction.bind(api.db) as (...args: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(api.db, "$transaction");
    for (let i = 0; i < times; i++) {
      spy.mockImplementationOnce((async (...args: unknown[]) => {
        if (when === "after") await real(...args);
        throw new Error("Connection to the database lost");
      }) as never);
    }
    return spy;
  }

  it.each(["before", "after"] as const)("tries again when the database fails just %s the commit, and doubles nothing", async (when) => {
    const kept = await create({ ...sticky, text: "ab" });
    let spy = failTransactions(1, when);
    const id = await create();
    spy.mockRestore();
    expect((await list()).map((o) => o.id)).toEqual([kept, id]);
    spy = failTransactions(1, when);
    expect((await patch(kept, { text: "aXb", x: 5 })).body).toMatchObject({ text: "aXb", x: 5 });
    spy.mockRestore();
    expect((await list())[0]).toMatchObject({ text: "aXb", x: 5 });
  });

  it("answers 503 if the database stays away, stores nothing, and then works again", async () => {
    const asha = await tab("editor");
    const spy = failTransactions(2, "before");
    expect((await api.call("POST", path(), tokens.editor, sticky)).status).toBe(503);
    spy.mockRestore();
    await asha.isClosed(CLOSE.tryAgain);
    expect(await list()).toEqual([]);
    const id = await create();
    await asha.connect(api);
    await expect.poll(() => Object.keys(asha.objects)).toEqual([id]);
  });

  it("every one of many waiting requests is tried again", async () => {
    await create();
    const spy = failTransactions(1, "after");
    const ids = await Promise.all(Array.from({ length: 30 }, (_, i) => create({ ...sticky, x: i })));
    spy.mockRestore();
    expect((await list()).map((o) => o.id).slice(1).sort()).toEqual([...ids].sort());
  });

  it("someone else's forged edit in the same batch doesn't take requests down with it", async () => {
    const id = await create();
    const asha = await tab("editor");
    asha.edit({ [id]: null });
    await asha.allSaved();
    const olga = await tab("owner");
    const undelete = change(olga, (doc) => doc.getMap<Y.Map<unknown>>("objects").get(id)!.delete(`deletedBy:${asha.doc.clientID}`));
    const creating = Array.from({ length: 10 }, () => create());
    olga.send(undelete);
    creating.push(...Array.from({ length: 10 }, () => create()));
    const ids = await Promise.all(creating);
    await olga.isClosed(CLOSE.forged);
    expect((await list()).map((o) => o.id).sort()).toEqual([...ids].sort());
  });

  it("keeps everything over a restart, and finishes requests that had arrived", async () => {
    const first = await start();
    const arrived = Array.from({ length: 20 }, () => first.call("POST", path(), tokens.editor, sticky));
    await Promise.race(arrived);
    await first.stop();
    const answers = await Promise.all(arrived);
    const saved = answers.filter(({ status }) => status === 201).map(({ body }) => body.id);
    expect(answers.every(({ status }) => status === 201 || status === 503)).toBe(true);
    expect((await list()).map((o) => o.id).sort()).toEqual(saved.sort());
  });
});

it("frames are kept in the shared document and sent to browsers like other objects", async () => {
  const [asha, olga] = [await tab("editor"), await tab("owner")];
  const id = await create({ type: "frame", x: 0, y: 0, w: 500, h: 400, text: "Ideas" });
  const inside = await create({ ...sticky, x: 50, y: 50 });
  await expect.poll(() => asha.objects[inside]).toBeDefined();
  // Through the API, only the frame itself moves.
  await patch(id, { x: 1000 });
  await expect.poll(() => olga.objects[id]?.x).toBe(1000);
  expect(olga.objects[inside]!.x).toBe(50);
  asha.edit({ [id]: null });
  await asha.allSaved();
  expect((await list()).map((o) => o.id)).toEqual([inside]);
  asha.history.undo();
  await asha.allSaved();
  expect((await list())[0]).toMatchObject({ id, type: "frame", text: "Ideas", x: 1000 });
});
