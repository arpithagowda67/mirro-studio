import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Role } from "@mirro/db";
import { startApi, type TestApi } from "./helpers.ts";

let api: TestApi;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());

/** A workspace with one user in each role, plus an outsider. */
async function team() {
  const [owner, editor, commenter, viewer, outsider] = await Promise.all(
    ["Owner", "Editor", "Commenter", "Viewer", "Outsider"].map((name) => api.register(name)),
  );
  const created = await api.call("POST", "/workspaces", owner!.token, { name: "Team" });
  const id = created.body.workspace.id as string;
  const roles: [typeof owner, Role][] = [
    [editor, "EDITOR"],
    [commenter, "COMMENTER"],
    [viewer, "VIEWER"],
  ];
  for (const [user, role] of roles) {
    const res = await api.call("POST", `/workspaces/${id}/members`, owner!.token, { email: user!.email, role });
    expect(res.status).toBe(201);
  }
  return { id, path: `/workspaces/${id}`, owner: owner!, editor: editor!, commenter: commenter!, viewer: viewer!, outsider: outsider! };
}

it("gives a new user their own workspace", async () => {
  const user = await api.register();
  const res = await api.call("GET", "/workspaces", user.token);
  expect(res.body.workspaces).toMatchObject([{ name: "My workspace", role: "OWNER" }]);
});

describe("workspace permissions", () => {
  it("lets every member read and shows each their own role", async () => {
    const t = await team();
    for (const [user, role] of [[t.owner, "OWNER"], [t.editor, "EDITOR"], [t.commenter, "COMMENTER"], [t.viewer, "VIEWER"]] as const) {
      const res = await api.call("GET", t.path, user.token);
      expect(res.body.workspace.role).toBe(role);
      expect(res.body.members).toHaveLength(4);
      expect(res.body.members[0]).not.toHaveProperty("passwordHash");
    }
  });

  it("lets only owners rename, delete and manage members", async () => {
    const t = await team();
    const actions = (token: string) => [
      api.call("PATCH", t.path, token, { name: "Hacked" }),
      api.call("DELETE", t.path, token),
      api.call("POST", `${t.path}/members`, token, { email: t.outsider.email, role: "OWNER" }),
      api.call("PATCH", `${t.path}/members/${t.editor.id}`, token, { role: "OWNER" }),
      api.call("DELETE", `${t.path}/members/${t.owner.id}`, token),
    ];
    for (const user of [t.editor, t.commenter, t.viewer]) {
      expect((await Promise.all(actions(user.token))).map((r) => r.status)).toEqual([403, 403, 403, 403, 403]);
    }
    expect((await Promise.all(actions(t.outsider.token))).map((r) => r.status)).toEqual([404, 404, 404, 404, 404]);
    expect((await api.call("GET", t.path, t.owner.token)).body.workspace.name).toBe("Team");
    expect((await api.call("PATCH", t.path, t.owner.token, { name: "Renamed" })).body.workspace.name).toBe("Renamed");
    expect((await api.call("DELETE", t.path, t.owner.token)).status).toBe(204);
    expect((await api.call("GET", t.path, t.owner.token)).status).toBe(404);
  });

  it("applies role changes and removals to tokens already issued", async () => {
    const t = await team();
    await api.call("PATCH", `${t.path}/members/${t.editor.id}`, t.owner.token, { role: "OWNER" });
    expect((await api.call("PATCH", t.path, t.editor.token, { name: "By editor" })).status).toBe(200);
    await api.call("DELETE", `${t.path}/members/${t.editor.id}`, t.owner.token);
    expect((await api.call("GET", t.path, t.editor.token)).status).toBe(404);
  });

  it("lets a member leave", async () => {
    const t = await team();
    expect((await api.call("DELETE", `${t.path}/members/${t.viewer.id}`, t.viewer.token)).status).toBe(204);
    expect((await api.call("GET", t.path, t.viewer.token)).status).toBe(404);
  });
});

describe("membership rules", () => {
  it("refuses unknown emails, duplicates and unknown roles", async () => {
    const t = await team();
    const add = (body: unknown) => api.call("POST", `${t.path}/members`, t.owner.token, body);
    expect((await add({ email: "nobody@example.test", role: "EDITOR" })).status).toBe(404);
    expect((await add({ email: t.editor.email, role: "OWNER" })).status).toBe(409);
    expect((await add({ email: t.outsider.email, role: "ADMIN" })).status).toBe(400);
  });

  it("keeps the last owner", async () => {
    const t = await team();
    const self = `${t.path}/members/${t.owner.id}`;
    expect((await api.call("PATCH", self, t.owner.token, { role: "VIEWER" })).status).toBe(409);
    expect((await api.call("DELETE", self, t.owner.token)).status).toBe(409);
    expect((await api.call("GET", t.path, t.owner.token)).body.workspace.role).toBe("OWNER");
  });

  it("keeps one owner when two owners remove each other at once", async () => {
    for (let round = 0; round < 5; round++) {
      const [a, b] = await Promise.all([api.register("A"), api.register("B")]);
      const { body } = await api.call("POST", "/workspaces", a.token, { name: "Race" });
      const path = `/workspaces/${body.workspace.id}/members`;
      await api.call("POST", path, a.token, { email: b.email, role: "OWNER" });
      const results = await Promise.all([
        api.call("DELETE", `${path}/${b.id}`, a.token),
        api.call("DELETE", `${path}/${a.id}`, b.token),
      ]);
      expect(results.filter((r) => r.status === 204)).toHaveLength(1);
      const owners = await api.db.workspaceMember.count({ where: { workspaceId: body.workspace.id, role: "OWNER" } });
      expect(owners).toBe(1);
    }
  });

  it("answers 404 for malformed IDs", async () => {
    const user = await api.register();
    expect((await api.call("GET", "/workspaces/not-an-id", user.token)).status).toBe(404);
    expect((await api.call("GET", "/workspaces/%00", user.token)).status).toBe(404);
  });
});
