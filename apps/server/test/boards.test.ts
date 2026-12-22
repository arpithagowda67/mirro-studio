import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Role } from "@mirro/db";
import { effectiveBoardRole } from "../src/access.ts";
import { startApi, type TestApi } from "./helpers.ts";

let api: TestApi;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());

/** A board owned by `owner`, with one workspace member per role and an outsider. */
async function setup() {
  const names = ["owner", "editor", "commenter", "viewer", "outsider"] as const;
  const users = await Promise.all(names.map((name) => api.register(name)));
  const u = Object.fromEntries(names.map((name, i) => [name, users[i]!])) as Record<
    (typeof names)[number],
    (typeof users)[number]
  >;
  const ws = await api.call("POST", "/workspaces", u.owner.token, { name: "Team" });
  const workspaceId = ws.body.workspace.id as string;
  for (const name of ["editor", "commenter", "viewer"] as const) {
    await api.call("POST", `/workspaces/${workspaceId}/members`, u.owner.token, {
      email: u[name].email,
      role: name.toUpperCase(),
    });
  }
  const created = await api.call("POST", `/workspaces/${workspaceId}/boards`, u.owner.token, { title: "Roadmap" });
  expect(created.status).toBe(201);
  const boardId = created.body.board.id as string;
  const path = `/boards/${boardId}`;
  const roleOf = async (token: string) => {
    const res = await api.call("GET", path, token);
    return res.status === 200 ? (res.body.board.role as Role) : res.status;
  };
  const link = async (role: Role) =>
    (await api.call("POST", `${path}/share-links`, u.owner.token, { role })).body.link as { id: string; token: string };
  const join = (token: string, shareToken: string) => api.call("POST", `/share/${shareToken}/join`, token);
  return { ...u, workspaceId, boardId, path, roleOf, link, join };
}

it.each<[Role | undefined, Role | undefined, Role | null]>([
  ["OWNER", "VIEWER", "OWNER"],
  ["EDITOR", undefined, "EDITOR"],
  ["EDITOR", "VIEWER", "VIEWER"],
  ["VIEWER", "OWNER", "OWNER"],
  [undefined, "COMMENTER", "COMMENTER"],
  [undefined, undefined, null],
])("workspace %s + board %s = %s", (workspace, board, expected) => {
  expect(effectiveBoardRole(workspace, board)).toBe(expected);
});

describe("boards", () => {
  it("enforces every role on the server", async () => {
    const t = await setup();
    const attempt = async (token: string) => [
      (await api.call("GET", t.path, token)).status,
      (await api.call("PATCH", t.path, token, { title: "Roadmap 2" })).status,
      (await api.call("POST", `/workspaces/${t.workspaceId}/boards`, token, { title: "Mine" })).status,
      (await api.call("GET", `${t.path}/share-links`, token)).status,
      (await api.call("POST", `${t.path}/share-links`, token, { role: "EDITOR" })).status,
      (await api.call("POST", `${t.path}/members`, token, { email: t.outsider.email, role: "OWNER" })).status,
      (await api.call("PATCH", `${t.path}/members/${t.viewer.id}`, token, { role: "OWNER" })).status,
      (await api.call("DELETE", t.path, token)).status,
    ];
    expect(await attempt(t.editor.token)).toEqual([200, 200, 201, 403, 403, 403, 403, 403]);
    expect(await attempt(t.commenter.token)).toEqual([200, 403, 403, 403, 403, 403, 403, 403]);
    expect(await attempt(t.viewer.token)).toEqual([200, 403, 403, 403, 403, 403, 403, 403]);
    expect(await attempt(t.outsider.token)).toEqual([404, 404, 404, 404, 404, 404, 404, 404]);
    expect((await api.call("DELETE", t.path, t.owner.token)).status).toBe(204);
    expect(await t.roleOf(t.owner.token)).toBe(404);
  });

  it("lists and searches only boards the user can open", async () => {
    const t = await setup();
    await api.call("POST", `/workspaces/${t.workspaceId}/boards`, t.editor.token, { title: "Sprint retro" });
    const titles = async (token: string, query = "") =>
      (await api.call("GET", `/boards${query}`, token)).body.boards.map((b: { title: string }) => b.title);
    expect(await titles(t.viewer.token)).toEqual(["Sprint retro", "Roadmap"]);
    expect(await titles(t.viewer.token, "?q=RETRO")).toEqual(["Sprint retro"]);
    expect(await titles(t.viewer.token, `?q=&workspaceId=${t.workspaceId}`)).toHaveLength(2);
    expect(await titles(t.outsider.token)).toEqual([]);
    expect(await titles(t.outsider.token, `?workspaceId=${t.workspaceId}`)).toEqual([]);
  });

  it("makes an editor the owner of a board they create, until they leave the workspace", async () => {
    const t = await setup();
    const { body } = await api.call("POST", `/workspaces/${t.workspaceId}/boards`, t.editor.token, { title: "Mine" });
    const mine = `/boards/${body.board.id}`;
    expect((await api.call("GET", mine, t.editor.token)).body.board.role).toBe("OWNER");
    await api.call("DELETE", `/workspaces/${t.workspaceId}/members/${t.editor.id}`, t.owner.token);
    expect((await api.call("GET", mine, t.editor.token)).status).toBe(404);
    expect((await api.call("GET", mine, t.owner.token)).body.board.role).toBe("OWNER");
  });
});

describe("board members", () => {
  it("overrides the workspace role, and falls back when removed", async () => {
    const t = await setup();
    const member = `${t.path}/members/${t.editor.id}`;
    await api.call("PATCH", member, t.owner.token, { role: "VIEWER" });
    expect(await t.roleOf(t.editor.token)).toBe("VIEWER");
    expect((await api.call("PATCH", t.path, t.editor.token, { title: "No" })).status).toBe(403);
    await api.call("DELETE", member, t.owner.token);
    expect(await t.roleOf(t.editor.token)).toBe("EDITOR");
  });

  it("adds a guest to one board without giving workspace access", async () => {
    const t = await setup();
    const add = { email: t.outsider.email, role: "COMMENTER" };
    expect((await api.call("POST", `${t.path}/members`, t.owner.token, add)).status).toBe(201);
    expect(await t.roleOf(t.outsider.token)).toBe("COMMENTER");
    expect((await api.call("GET", `/workspaces/${t.workspaceId}`, t.outsider.token)).status).toBe(404);
    const { members } = (await api.call("GET", `${t.path}/members`, t.owner.token)).body;
    expect(members).toHaveLength(5);
    expect(members.find((m: { id: string }) => m.id === t.outsider.id)).toMatchObject({
      role: "COMMENTER",
      workspaceRole: null,
      hasBoardRole: true,
    });
  });

  it("can't demote a workspace owner or change a stranger", async () => {
    const t = await setup();
    const change = (id: string) => api.call("PATCH", `${t.path}/members/${id}`, t.owner.token, { role: "VIEWER" });
    expect((await change(t.owner.id)).status).toBe(409);
    expect((await change(t.outsider.id)).status).toBe(404);
  });
});

describe("share links", () => {
  it("gives the link's role after joining, not before", async () => {
    const t = await setup();
    const { token } = await t.link("EDITOR");
    expect((await api.call("GET", `/share/${token}`, t.outsider.token)).body).toEqual({ title: "Roadmap", role: "EDITOR" });
    expect(await t.roleOf(t.outsider.token)).toBe(404);
    expect((await t.join(t.outsider.token, token)).body).toEqual({ boardId: t.boardId });
    expect(await t.roleOf(t.outsider.token)).toBe("EDITOR");
  });

  it("raises a role but never lowers one", async () => {
    const t = await setup();
    const [viewer, editor] = [await t.link("VIEWER"), await t.link("EDITOR")];
    await t.join(t.editor.token, viewer.token);
    expect(await t.roleOf(t.editor.token)).toBe("EDITOR");
    await t.join(t.owner.token, viewer.token);
    expect(await t.roleOf(t.owner.token)).toBe("OWNER");
    await t.join(t.commenter.token, editor.token);
    expect(await t.roleOf(t.commenter.token)).toBe("EDITOR");
  });

  it("stops working when revoked, and can't grant ownership", async () => {
    const t = await setup();
    const link = await t.link("VIEWER");
    expect((await api.call("DELETE", `${t.path}/share-links/${link.id}`, t.owner.token)).status).toBe(204);
    expect((await t.join(t.outsider.token, link.token)).status).toBe(404);
    expect((await api.call("GET", `${t.path}/share-links`, t.owner.token)).body.links).toEqual([]);
    expect((await api.call("POST", `${t.path}/share-links`, t.owner.token, { role: "OWNER" })).status).toBe(400);
    expect((await t.join(t.outsider.token, "guess")).status).toBe(404);
    const live = await t.link("VIEWER");
    expect((await api.call("GET", `/share/${live.token}`)).status).toBe(401);
  });

  it("can't be revoked through another board", async () => {
    const [a, b] = [await setup(), await setup()];
    const link = await a.link("VIEWER");
    expect((await api.call("DELETE", `${b.path}/share-links/${link.id}`, b.owner.token)).status).toBe(404);
    expect((await a.join(a.outsider.token, link.token)).status).toBe(200);
  });
});
