import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { WebSocket } from "ws";
import * as Y from "yjs";
import {
  createHistory, fromBase64, readObjects, toBase64,
  type CanvasObject, type Changes, type Person, type Restored, type Role, type ServerMessage,
} from "@mirro/board";
import { hashPassword } from "../src/auth/password.ts";
import { createTokenService } from "../src/auth/tokens.ts";
import { createWorkspace } from "../src/workspaces/routes.ts";
import { testSecret, type TestApi } from "./helpers.ts";

export const note = (id: string, fields: Partial<CanvasObject> = {}): CanvasObject => ({
  id, type: "sticky", x: 0, y: 0, w: 200, h: 200, z: 1, text: "", color: "yellow", ...fields,
});

type User = Awaited<ReturnType<TestApi["register"]>>;

// Hashing is slow on purpose, so everyone in these tests shares one hash. Signing up is tested elsewhere.
const passwordHash = hashPassword("correct horse");

export async function createUser({ db }: TestApi, name = "Test User"): Promise<User> {
  const email = `${randomUUID()}@example.test`;
  const user = await db.user.create({ data: { name, email, color: "#2563eb", passwordHash: await passwordHash } });
  await createWorkspace(db, user.id, "My workspace");
  return { id: user.id, email, token: await createTokenService(testSecret, db).issue(user) };
}

/** A board and one person per role, plus someone without access. */
export async function setupBoard(api: TestApi) {
  const [owner, editor, commenter, viewer, outsider] = await Promise.all(
    ["Olga", "Asha", "Chitra", "Vik", "Omar"].map((name) => createUser(api, name)),
  ) as [User, User, User, User, User];
  const workspaceId = (await api.call("GET", "/workspaces", owner.token)).body.workspaces[0].id as string;
  const { body } = await api.call("POST", `/workspaces/${workspaceId}/boards`, owner.token, { title: "Live" });
  const boardId = body.board.id as string;
  const setRole = async (user: User, role: Role) => {
    const res = await api.call("POST", `/boards/${boardId}/members`, owner.token, { email: user.email, role });
    expect(res.status).toBe(201);
  };
  await Promise.all([setRole(editor, "EDITOR"), setRole(commenter, "COMMENTER"), setRole(viewer, "VIEWER")]);
  return { owner, editor, commenter, viewer, outsider, workspaceId, boardId, setRole };
}

export const savedRows = (api: TestApi, boardId: string) => api.db.boardUpdate.count({ where: { boardId } });

/** The board as someone would find it who only has the database. */
export async function boardInDatabase(api: TestApi, boardId: string) {
  const doc = new Y.Doc();
  const snapshot = await api.db.boardSnapshot.findFirst({ where: { boardId }, orderBy: { lastUpdateId: "desc" } });
  // The first 32 bytes of a snapshot are its checksum.
  if (snapshot) Y.applyUpdate(doc, snapshot.state.subarray(32));
  // In the order they were saved, as the server loads them. PostgreSQL promises no order by itself.
  const where = { boardId, id: { gt: snapshot?.lastUpdateId ?? 0n } };
  for (const { data } of await api.db.boardUpdate.findMany({ where, orderBy: { id: "asc" } })) Y.applyUpdate(doc, data);
  return readObjects(doc);
}

export const liveUrl = (api: { url: string }) => `${api.url.replace("http", "ws")}/api/live`;

/** Opens a bare connection and resolves to the code it is closed with. */
export function closeCode(api: TestApi, ...messages: (string | Uint8Array)[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(liveUrl(api));
    socket.on("open", () => messages.forEach((message) => socket.send(message)));
    socket.on("close", resolve);
    socket.on("error", reject);
  });
}

/**
 * One browser tab. It sends every edit no matter what its role is, like a program that ignores the
 * rules, because the server has to refuse those by itself.
 *
 * With `hearsRestores: false` it is like a tab that was opened before restores existed.
 */
export function openTab(boardId: string, token: string, hearsRestores = true, hearsComments = true) {
  const doc = new Y.Doc();
  const history = createHistory(doc);
  let socket: WebSocket | undefined;
  const tab = {
    doc,
    history,
    role: undefined as Role | undefined,
    sent: 0,
    saved: 0,
    closedWith: undefined as number | undefined,
    people: [] as Person[],
    peopleMessages: 0,
    commentMessages: 0,
    /** What the server told about restores: when joining, and while connected. */
    joinedRestored: undefined as Restored | null | undefined,
    restores: [] as Restored[],
    show: (change: object) => socket!.send(JSON.stringify({ type: "presence", ...change })),
    get objects() {
      return readObjects(doc);
    },
    text: (id: string) => readObjects(doc)[id]?.text,
    edit: (changes: Changes) => history.edit(changes),
    type: (id: string, after: string) => history.type(id, readObjects(doc)[id]?.text ?? "", after),
    send(update: Uint8Array) {
      tab.sent++;
      socket!.send(update);
    },
    /** Connects and exchanges whatever either side is missing. Resolves once the server has let us in. */
    connect(api: { url: string }) {
      return new Promise<void>((resolve, reject) => {
        const current = (socket = new WebSocket(liveUrl(api)));
        tab.closedWith = undefined;
        tab.sent = tab.saved = 0;
        tab.people = [];
        current.on("open", () =>
          current.send(JSON.stringify({ type: "join", token, boardId, vector: toBase64(Y.encodeStateVector(doc)), ...(hearsRestores && { hearsRestores }), ...(hearsComments && { hearsComments }) })),
        );
        current.on("message", (data: Buffer, isBinary) => {
          if (isBinary) return Y.applyUpdate(doc, data, "server");
          const message = JSON.parse(data.toString()) as ServerMessage;
          if (message.type === "saved") tab.saved = message.count;
          else if (message.type === "people" && ++tab.peopleMessages) tab.people = updatePeople(tab.people, message);
          else if (message.type === "comments") tab.commentMessages++;
          else if (message.type === "restored") tab.restores.push(message);
          else if (message.type !== "people" && message.type !== "closing") tab.role = message.role;
          if (message.type !== "joined") return;
          tab.joinedRestored = message.restored;
          const missing = Y.encodeStateAsUpdate(doc, fromBase64(message.vector));
          // Two zero bytes are an empty update.
          if (missing.length > 2) tab.send(missing);
          resolve();
        });
        current.on("close", (code) => {
          tab.closedWith = code;
          reject(new Error(`Closed with ${code}`));
        });
        current.on("error", reject);
      });
    },
    async disconnect() {
      socket!.terminate();
      await tab.isClosed(1006);
    },
    isClosed: (code: number) => expect.poll(() => tab.closedWith, { timeout: 10_000 }).toBe(code),
    allSaved: () => expect.poll(() => tab.saved, { timeout: 10_000 }).toBe(tab.sent),
    shows: (objects: unknown) => expect.poll(() => tab.objects, { timeout: 10_000 }).toEqual(objects),
  };
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "server" && socket?.readyState === WebSocket.OPEN) tab.send(update);
  });
  return tab;
}

function updatePeople(people: Person[], { all, here, left }: Extract<ServerMessage, { type: "people" }>): Person[] {
  const next = new Map(all ? [] : people.map((person) => [person.id, person]));
  for (const id of left) next.delete(id);
  for (const change of here) next.set(change.id, { ...next.get(change.id), ...change } as Person);
  return [...next.values()];
}
export type Tab = ReturnType<typeof openTab>;

export async function connected(api: { url: string }, boardId: string, user: { token: string }, hearsRestores = true) {
  const tab = openTab(boardId, user.token, hearsRestores);
  await tab.connect(api);
  return tab;
}

/**
 * The bytes of one change by a program that starts from what `tab` has. It writes with a session
 * number of its own, or with `session`, which may be someone else's.
 */
export function change(tab: Tab, make: (doc: Y.Doc) => void, session?: number): Uint8Array {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(tab.doc));
  if (session !== undefined) doc.clientID = session;
  const before = Y.encodeStateVector(doc);
  make(doc);
  return Y.encodeStateAsUpdate(doc, before);
}
