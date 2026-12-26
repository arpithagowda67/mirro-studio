import { SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startApi, testSecret, type TestApi } from "./helpers.ts";

let api: TestApi;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());

describe("registration and login", () => {
  it("waits its turn when every database connection is busy", async () => {
    const busy = Array.from({ length: 10 }, () => api.db.$transaction((tx) => tx.$executeRaw`SELECT pg_sleep(3)`));
    await api.register();
    await Promise.all(busy);
  });

  it("registers, then logs in with any email casing", async () => {
    const user = await api.register("Asha");
    const login = await api.call("POST", "/auth/login", undefined, {
      email: ` ${user.email.toUpperCase()} `,
      password: "correct horse",
    });
    expect(login.status).toBe(200);
    const me = await api.call("GET", "/me", login.body.token);
    expect(me.body.user).toMatchObject({ id: user.id, name: "Asha", email: user.email });
  });

  it("never returns or stores the plain password", async () => {
    const user = await api.register();
    const me = await api.call("GET", "/me", user.token);
    expect(Object.keys(me.body.user).sort()).toEqual(["color", "email", "id", "name"]);
    const row = await api.db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.passwordHash).toMatch(/^scrypt\$/);
    expect(row.passwordHash).not.toContain("correct horse");
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    const { email } = await api.register();
    const wrong = await api.call("POST", "/auth/login", undefined, { email, password: "wrong password" });
    const unknown = await api.call("POST", "/auth/login", undefined, {
      email: "nobody@example.test",
      password: "wrong password",
    });
    expect(wrong.status).toBe(401);
    expect(unknown).toEqual(wrong);
  });

  it("rejects duplicates, even when they arrive at the same time", async () => {
    const body = { name: "Twin", email: `twin-${Date.now()}@example.test`, password: "correct horse" };
    const results = await Promise.all([1, 2, 3].map(() => api.call("POST", "/auth/register", undefined, body)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  it.each([
    [{ name: "A", email: "bad", password: "correct horse" }],
    [{ name: "A", email: "a@example.test", password: "short" }],
    [{ name: "  ", email: "a@example.test", password: "correct horse" }],
    [{ name: "A\0", email: "a@example.test", password: "correct horse" }],
    [undefined],
  ])("rejects invalid registration %#", async (body) => {
    expect((await api.call("POST", "/auth/register", undefined, body)).status).toBe(400);
  });
});

describe("tokens", () => {
  const sign = (sub: string, secret: string, expires: string) =>
    new SignJWT({ ver: 0 })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(sub)
      .setExpirationTime(expires)
      .sign(new TextEncoder().encode(secret));

  it("rejects missing, forged, unsigned and expired tokens", async () => {
    const { id } = await api.register();
    const none = [{ alg: "none" }, { sub: id, ver: 0 }]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
      .join(".");
    const bad = [
      undefined,
      "garbage",
      `${none}.`,
      await sign(id, "a-different-secret-of-32-characters!!", "1h"),
      await sign(id, testSecret, "-1h"),
    ];
    for (const token of bad) expect((await api.call("GET", "/me", token)).status).toBe(401);
    // The same helper with the right secret works, so the failures above are meaningful.
    expect((await api.call("GET", "/me", await sign(id, testSecret, "1h"))).status).toBe(200);
  });

  it("end a sign-in after a day", async () => {
    const { email, token } = await api.register();
    const login = await api.call("POST", "/auth/login", undefined, { email, password: "correct horse" });
    for (const each of [token, login.body.token as string]) {
      const { iat, exp } = JSON.parse(Buffer.from(each.split(".")[1]!, "base64url").toString()) as { iat: number; exp: number };
      expect(exp - iat).toBe(24 * 60 * 60);
    }
  });

  it("stops working when the user is deleted", async () => {
    const user = await api.register();
    await api.db.user.delete({ where: { id: user.id } });
    expect((await api.call("GET", "/me", user.token)).status).toBe(401);
  });
});

describe("profile", () => {
  it("updates only name and colour", async () => {
    const user = await api.register();
    const res = await api.call("PATCH", "/me", user.token, {
      name: "New Name",
      color: "#112233",
      email: "stolen@example.test",
      tokenVersion: 99,
    });
    expect(res.body.user).toEqual({ id: user.id, name: "New Name", color: "#112233", email: user.email });
    expect((await api.call("PATCH", "/me", user.token, { color: "red" })).status).toBe(400);
  });

  it("changes the password and signs out older sessions", async () => {
    const user = await api.register();
    const change = (currentPassword: string) =>
      api.call("POST", "/me/password", user.token, { currentPassword, newPassword: "new password 1" });
    expect((await change("wrong password")).status).toBe(400);
    const changed = await change("correct horse");
    expect(changed.status).toBe(200);
    expect((await api.call("GET", "/me", user.token)).status).toBe(401);
    expect((await api.call("GET", "/me", changed.body.token)).status).toBe(200);
    const login = (password: string) => api.call("POST", "/auth/login", undefined, { email: user.email, password });
    expect((await login("correct horse")).status).toBe(401);
    expect((await login("new password 1")).status).toBe(200);
  });
});

it("limits repeated login attempts", async () => {
  const limited = await startApi(undefined, 2);
  const attempt = () =>
    limited.call("POST", "/auth/login", undefined, { email: "x@example.test", password: "wrong password" });
  expect([(await attempt()).status, (await attempt()).status, (await attempt()).status]).toEqual([401, 401, 429]);
  await limited.stop();
});
