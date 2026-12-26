import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startApi, type TestApi } from "./helpers.ts";

let api: TestApi;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());

const demo = async () => {
  const { status, body } = await api.call("POST", "/auth/demo");
  expect(status).toBe(201);
  return body as { token: string; user: { id: string; name: string; email: string }; boardId: string; commentId: string };
};

describe("try the demo", () => {
  it("gives each visitor an account and a filled board of their own", async () => {
    const [a, b] = await Promise.all([demo(), demo()]);
    expect(a.user.id).not.toBe(b.user.id);
    expect(Object.keys(a.user).sort()).toEqual(["color", "email", "id", "name"]);

    const board = await api.call("GET", `/boards/${a.boardId}`, a.token);
    expect(board.body.board).toMatchObject({ role: "OWNER", title: "Demo: plan a plant shop" });
    const rows = await api.db.boardUpdate.count({ where: { boardId: a.boardId } });
    expect(rows).toBeGreaterThan(0);
    // Not the other visitor's.
    expect((await api.call("GET", `/boards/${b.boardId}`, a.token)).status).toBe(404);
    expect((await api.call("GET", "/boards", a.token)).body.boards).toHaveLength(1);
  });

  it("welcomes them with a comment and a notification", async () => {
    const { token, user, boardId, commentId } = await demo();
    const { comments } = (await api.call("GET", `/boards/${boardId}/comments`, token)).body;
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ id: commentId, objectId: null, mentions: [{ id: user.id, name: user.name }] });
    const { body } = await api.call("GET", "/notifications", token);
    expect(JSON.stringify(body)).toContain(boardId);
  });

  it("makes accounts that nobody can sign in to with a password", async () => {
    const { user } = await demo();
    expect((await api.call("POST", "/auth/login", undefined, { email: user.email, password: "none" })).status).toBe(401);
    // The guide can open every demo board, so nobody may sign in as, or register, that account.
    for (const route of ["login", "register"]) {
      expect((await api.call("POST", `/auth/${route}`, undefined, { name: "Eve", email: "demo-guide", password: "a password" })).status).toBe(400);
    }
  });

  it("works when many arrive at once, even as the very first", async () => {
    await api.db.user.deleteMany({ where: { email: "demo-guide" } });
    const all = await Promise.all(Array.from({ length: 8 }, demo));
    expect(new Set(all.map((d) => d.boardId)).size).toBe(8);
  });
});

it("limits how many demos one address can start", async () => {
  const strict = await startApi(undefined, 2);
  try {
    const answers = [];
    for (let i = 0; i < 3; i++) answers.push((await strict.call("POST", "/auth/demo")).status);
    expect(answers).toEqual([201, 201, 429]);
    // Signing in has its own limit.
    expect((await strict.call("POST", "/auth/login", undefined, { email: "nobody@example.test", password: "x" })).status).toBe(401);
  } finally {
    await strict.stop();
  }
});
