import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startApi, type TestApi } from "./helpers.ts";
import { connected, createUser, note, openTab, setupBoard, type Tab } from "./live-helpers.ts";

let api: TestApi;
let people: Awaited<ReturnType<typeof setupBoard>>;
let boardId: string;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  people = await setupBoard(api);
  boardId = people.boardId;
});

type Someone = { id: string; token: string };
const post = (by: Someone, fields: object = {}, board = boardId) =>
  api.call("POST", `/boards/${board}/comments`, by.token, { id: randomUUID(), body: "Hello", ...fields });
const list = async (by: Someone, board = boardId) => (await api.call("GET", `/boards/${board}/comments`, by.token)).body.comments;
const inbox = async (by: Someone) => (await api.call("GET", "/notifications", by.token)).body;
const read = (by: Someone, body?: object) => api.call("POST", "/notifications/read", by.token, body);
const remove = (user: Someone) => api.call("DELETE", `/boards/${boardId}/members/${user.id}`, people.owner.token);
const rows = async () => ({
  comments: await api.db.comment.count({ where: { boardId } }),
  mentions: await api.db.mention.count({ where: { comment: { boardId } } }),
  notifications: await api.db.notification.count({ where: { boardId } }),
});
const nothing = { comments: 0, mentions: 0, notifications: 0 };

async function drawNote(id: string, board = boardId, by: Someone = people.editor) {
  const tab = await connected(api, board, by);
  tab.edit({ [id]: note(id) });
  await tab.allSaved();
  return tab;
}

describe("who may do what", () => {
  it("owners, editors and commenters read and write; viewers only read", async () => {
    const { owner, editor, commenter, viewer } = people;
    for (const person of [owner, editor, commenter]) expect((await post(person)).status).toBe(201);
    expect((await post(viewer)).status).toBe(403);
    for (const person of [owner, editor, commenter, viewer]) expect(await list(person)).toHaveLength(3);
  });

  it("outsiders and people who aren't signed in get nothing", async () => {
    expect((await post(people.outsider)).status).toBe(404);
    expect((await api.call("GET", `/boards/${boardId}/comments`, people.outsider.token)).status).toBe(404);
    for (const path of [`/boards/${boardId}/comments`, "/notifications"]) expect((await api.call("GET", path)).status).toBe(401);
    expect((await api.call("POST", "/notifications/read", undefined, {})).status).toBe(401);
    expect((await api.call("GET", `/boards/${randomUUID()}/comments`, people.owner.token)).status).toBe(404);
    expect(await rows()).toEqual(nothing);
  });

  it("losing access or the role takes effect at once", async () => {
    expect((await post(people.commenter)).status).toBe(201);
    await people.setRole(people.commenter, "VIEWER");
    expect((await post(people.commenter)).status).toBe(403);
    await remove(people.commenter);
    expect((await post(people.commenter)).status).toBe(404);
    expect((await api.call("GET", `/boards/${boardId}/comments`, people.commenter.token)).status).toBe(404);
    expect(await list(people.owner)).toHaveLength(1);
  });

  it("a removal that is under way decides, even if the comment came before it ended", async () => {
    let answer: ReturnType<typeof post>;
    await api.db.$transaction(async (tx) => {
      await tx.boardMember.delete({ where: { boardId_userId: { boardId, userId: people.commenter.id } } });
      answer = post(people.commenter);
      await new Promise((done) => setTimeout(done, 300));
    });
    expect((await answer!).status).toBe(404);
    expect(await rows()).toEqual(nothing);
  });
});

describe("what a comment is about", () => {
  it("belongs to an object, or to the board", async () => {
    await drawNote("n1");
    await post(people.commenter, { objectId: "n1", body: "  On the note  " });
    await post(people.owner, { body: "On the board" });
    expect(await list(people.viewer)).toMatchObject([
      { objectId: "n1", body: "On the note", author: { id: people.commenter.id, name: "Chitra" }, mentions: [] },
      { objectId: null, body: "On the board", author: { id: people.owner.id, name: "Olga" } },
    ]);
  });

  it("never shows anyone's email address", async () => {
    await post(people.owner, { mentions: [people.editor.id] });
    const text = JSON.stringify([await list(people.viewer), await inbox(people.editor)]);
    expect(text).not.toContain("@example.test");
  });

  it("refuses an object that isn't on this board: unknown, deleted, or on another board", async () => {
    const other = await setupBoard(api);
    await drawNote("elsewhere", other.boardId, other.editor);
    const tab = await drawNote("gone");
    tab.edit({ gone: null });
    await tab.allSaved();
    for (const objectId of ["unknown", "gone", "elsewhere", "__proto__", "a\0b"]) {
      expect((await post(people.owner, { objectId })).status).toBe(404);
    }
    expect(await rows()).toEqual(nothing);
  });

  it("stays when its object is deleted", async () => {
    const tab = await drawNote("n1");
    await post(people.commenter, { objectId: "n1" });
    tab.edit({ n1: null });
    await tab.allSaved();
    expect(await list(people.owner)).toMatchObject([{ objectId: "n1" }]);
  });

  it("refuses bodies that make no sense", async () => {
    const wrong = [{ body: "" }, { body: "   " }, { body: "x".repeat(2001) }, { body: "a\0b" }, { body: 5 }, { id: "x" }, { objectId: "" },
      { mentions: ["x"] }, { mentions: Array.from({ length: 21 }, () => randomUUID()) }];
    for (const fields of wrong) expect((await post(people.owner, fields)).status).toBe(400);
    expect(await rows()).toEqual(nothing);
  });
});

describe("mentions", () => {
  it("tells each person mentioned once, and never the author", async () => {
    const { owner, editor, viewer, commenter } = people;
    const { body } = await post(commenter, { body: "@Asha @Vik look", mentions: [editor.id, viewer.id, editor.id, commenter.id] });
    expect(body.comment.mentions.map((m: { name: string }) => m.name).sort()).toEqual(["Asha", "Vik"]);
    for (const person of [editor, viewer]) {
      expect(await inbox(person)).toMatchObject({
        unread: 1,
        notifications: [{ type: "MENTION", readAt: null, board: { id: boardId, title: "Live" }, comment: { id: body.comment.id, body: "@Asha @Vik look", author: { name: "Chitra" } } }],
      });
    }
    for (const person of [owner, commenter]) expect(await inbox(person)).toEqual({ unread: 0, notifications: [] });
  });

  it("reaches people who have the board through its workspace", async () => {
    const colleague = await createUser(api, "Wes");
    await api.call("POST", `/workspaces/${people.workspaceId}/members`, people.owner.token, { email: colleague.email, role: "VIEWER" });
    expect((await post(people.owner, { mentions: [colleague.id] })).status).toBe(201);
    expect((await inbox(colleague)).unread).toBe(1);
  });

  it("posts nothing at all if someone mentioned can't open the board", async () => {
    await remove(people.viewer);
    for (const stranger of [people.outsider.id, people.viewer.id, randomUUID()]) {
      expect((await post(people.owner, { mentions: [people.editor.id, stranger] })).status).toBe(422);
    }
    expect(await rows()).toEqual(nothing);
    expect((await inbox(people.editor)).unread).toBe(0);
  });

  it.each(["Mention", "Notification"])("leaves nothing behind when saving the %s fails", async (table) => {
    const name = `refuse_${randomUUID().replaceAll("-", "")}`;
    await api.db.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW."userId" = '${people.viewer.id}' THEN RAISE EXCEPTION 'refused by the test'; END IF; RETURN NEW; END $$`);
    await api.db.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE INSERT ON "${table}" FOR EACH ROW EXECUTE FUNCTION ${name}()`);
    try {
      expect((await post(people.owner, { mentions: [people.editor.id, people.viewer.id] })).status).toBe(500);
      expect(await rows()).toEqual(nothing);
    } finally {
      await api.db.$executeRawUnsafe(`DROP TRIGGER ${name} ON "${table}"`);
      await api.db.$executeRawUnsafe(`DROP FUNCTION ${name}()`);
    }
  });
});

describe("threads", () => {
  const start = async (by: Someone, fields: object = {}) => (await post(by, fields)).body.comment;
  const told = async (by: Someone) => (await inbox(by)).notifications.map((n: { type: string }) => n.type);

  it("a reply belongs to the thread and its object, even after that object was deleted", async () => {
    const tab = await drawNote("n1");
    const first = await start(people.commenter, { objectId: "n1" });
    expect(first.parentId).toBeNull();
    tab.edit({ n1: null });
    await tab.allSaved();
    const reply = await post(people.owner, { parentId: first.id });
    expect(reply).toMatchObject({ status: 201, body: { comment: { parentId: first.id, objectId: "n1" } } });
    // Replying to a reply goes on in the same thread.
    const second = await post(people.editor, { parentId: reply.body.comment.id });
    expect(second.body.comment.parentId).toBe(first.id);
    expect((await list(people.viewer)).map((c: { parentId: string | null }) => c.parentId)).toEqual([null, first.id, first.id]);
  });

  it("tells everyone in the conversation once, but not whoever writes", async () => {
    const first = await start(people.commenter);
    await post(people.owner, { parentId: first.id });
    await post(people.owner, { parentId: first.id });
    await post(people.editor, { parentId: first.id });
    expect(await told(people.commenter)).toEqual(["REPLY", "REPLY", "REPLY"]);
    expect(await told(people.owner)).toEqual(["REPLY"]);
    expect(await told(people.editor)).toEqual([]);
    expect(await told(people.viewer)).toEqual([]);
  });

  it("tells someone who is also mentioned only about the mention", async () => {
    const first = await start(people.commenter);
    await post(people.owner, { parentId: first.id, mentions: [people.commenter.id, people.viewer.id] });
    expect(await told(people.commenter)).toEqual(["MENTION"]);
    expect(await told(people.viewer)).toEqual(["MENTION"]);
  });

  it("goes on without someone who has left the board", async () => {
    const first = await start(people.commenter);
    await remove(people.commenter);
    expect((await post(people.owner, { parentId: first.id })).status).toBe(201);
    expect((await rows()).notifications).toBe(0);
  });

  it("refuses viewers, and threads that are unknown or on another board", async () => {
    const other = await setupBoard(api);
    const elsewhere = (await post(other.owner, {}, other.boardId)).body.comment;
    const first = await start(people.owner);
    expect((await post(people.viewer, { parentId: first.id })).status).toBe(403);
    for (const parentId of [randomUUID(), elsewhere.id]) expect((await post(people.owner, { parentId })).status).toBe(404);
    expect((await post(people.owner, { parentId: "x" })).status).toBe(400);
    expect((await rows()).comments).toBe(1);
  });

  it("sent twice, it is one reply with one notification", async () => {
    const first = await start(people.commenter);
    const reply = { id: randomUUID(), parentId: first.id };
    const answers = await Promise.all([1, 2, 3].map(() => post(people.owner, reply)));
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 200, 201]);
    expect(await rows()).toEqual({ comments: 2, mentions: 0, notifications: 1 });
  });
});

describe("changing comments", () => {
  const start = async (by: Someone, fields: object = {}) => (await post(by, fields)).body.comment;
  const change = (by: Someone, id: string, body: object, board = boardId) => api.call("PATCH", `/boards/${board}/comments/${id}`, by.token, body);
  const erase = (by: Someone, id: string) => api.call("DELETE", `/boards/${boardId}/comments/${id}`, by.token);

  it("only the author edits the text, and others see that it was edited", async () => {
    const { id, edited } = await start(people.commenter);
    expect(edited).toBe(false);
    for (const person of [people.owner, people.editor, people.viewer]) expect((await change(person, id, { body: "No" })).status).toBe(403);
    expect((await change(people.outsider, id, { body: "No" })).status).toBe(404);
    for (const body of [{ body: " " }, { body: "x".repeat(2001) }, { resolved: "yes" }]) expect((await change(people.commenter, id, body)).status).toBe(400);
    await new Promise((done) => setTimeout(done, 1100));
    expect((await change(people.commenter, id, { body: " Better " })).body.comment).toMatchObject({ body: "Better", edited: true });
    expect(await list(people.viewer)).toMatchObject([{ body: "Better", edited: true }]);
  });

  it("commenters resolve and reopen a conversation, which doesn't count as an edit, and a reply reopens it", async () => {
    const { id } = await start(people.owner);
    const reply = await start(people.editor, { parentId: id });
    await new Promise((done) => setTimeout(done, 1100));
    expect((await change(people.viewer, id, { resolved: true })).status).toBe(403);
    expect((await change(people.commenter, reply.id, { resolved: true })).status).toBe(400);
    const { body } = await change(people.commenter, id, { resolved: true });
    expect(body.comment).toMatchObject({ resolvedAt: expect.any(String), edited: false });
    expect((await change(people.editor, id, { resolved: false })).body.comment.resolvedAt).toBeNull();
    await change(people.editor, id, { resolved: true });
    await start(people.commenter, { parentId: id });
    expect((await list(people.owner))[0].resolvedAt).toBeNull();
  });

  it("authors delete their own unless others have replied; the owner deletes any, with replies and notifications", async () => {
    const own = await start(people.commenter);
    expect((await erase(people.editor, own.id)).status).toBe(403);
    expect((await erase(people.commenter, own.id)).status).toBe(204);
    expect((await erase(people.commenter, own.id)).status).toBe(404);
    const answered = await start(people.commenter);
    await start(people.commenter, { parentId: answered.id });
    const reply = await start(people.editor, { parentId: answered.id });
    expect((await erase(people.commenter, answered.id)).status).toBe(409);
    expect((await erase(people.editor, reply.id)).status).toBe(204);
    await start(people.editor, { parentId: answered.id });
    expect((await rows()).notifications).toBeGreaterThan(0);
    expect((await erase(people.owner, answered.id)).status).toBe(204);
    expect(await rows()).toEqual(nothing);
  });

  it("can't reach a comment through another board, and tells everyone on the board", async () => {
    const { id } = await start(people.owner);
    const other = await setupBoard(api);
    expect((await change(other.owner, id, { resolved: true }, other.boardId)).status).toBe(404);
    const tab = await connected(api, boardId, people.viewer);
    await change(people.owner, id, { resolved: true });
    await expect.poll(() => tab.commentMessages).toBe(1);
    await erase(people.owner, id);
    await expect.poll(() => tab.commentMessages).toBe(2);
  });
});

describe("sending the same comment twice", () => {
  it("creates one, whether one after the other or at once", async () => {
    const comment = { id: randomUUID(), mentions: [people.editor.id] };
    expect((await post(people.owner, comment)).status).toBe(201);
    expect((await post(people.owner, comment)).status).toBe(200);
    const atOnce = { id: randomUUID(), mentions: [people.editor.id] };
    const answers = await Promise.all(Array.from({ length: 6 }, () => post(people.owner, atOnce)));
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 200, 200, 200, 200, 201]);
    for (const { body } of answers) expect(body.comment.id).toBe(atOnce.id);
    expect(await rows()).toEqual({ comments: 2, mentions: 2, notifications: 2 });
  });

  it("works even if the object was deleted in between", async () => {
    const tab = await drawNote("n1");
    const comment = { id: randomUUID(), objectId: "n1" };
    await post(people.owner, comment);
    tab.edit({ n1: null });
    await tab.allSaved();
    expect(await post(people.owner, comment)).toMatchObject({ status: 200, body: { comment: { objectId: "n1" } } });
  });

  it("doesn't reveal a comment of someone else, or one on another board", async () => {
    const id = randomUUID();
    await post(people.owner, { id, body: "Secret" });
    const other = await setupBoard(api);
    for (const answer of [await post(people.editor, { id }), await post(other.owner, { id }, other.boardId)]) {
      expect(answer.status).toBe(409);
      expect(JSON.stringify(answer.body)).not.toContain("Secret");
    }
  });
});

describe("notifications", () => {
  it("can be marked as read one by one or all together, only by their owner", async () => {
    for (let i = 0; i < 3; i++) await post(people.owner, { body: `Number ${i}`, mentions: [people.editor.id, people.viewer.id] });
    const { notifications } = await inbox(people.editor);
    expect(notifications.map((n: { comment: { body: string } }) => n.comment.body)).toEqual(["Number 2", "Number 1", "Number 0"]);
    const ids = [notifications[0].id];
    await read(people.viewer, { ids });
    expect((await inbox(people.editor)).unread).toBe(3);
    expect((await read(people.editor, { ids })).status).toBe(204);
    const after = await inbox(people.editor);
    expect(after.unread).toBe(2);
    expect(after.notifications[0].readAt).not.toBeNull();
    expect((await read(people.editor)).status).toBe(204);
    expect((await inbox(people.editor)).unread).toBe(0);
    expect((await inbox(people.viewer)).unread).toBe(3);
    for (const body of [{ ids: [] }, { ids: ["x"] }, { ids: "all" }]) expect((await read(people.editor, body)).status).toBe(400);
  });

  it("are hidden while their board can't be opened, and stay unread", async () => {
    await post(people.owner, { mentions: [people.viewer.id] });
    const [{ id }] = (await inbox(people.viewer)).notifications;
    await remove(people.viewer);
    expect(await inbox(people.viewer)).toEqual({ unread: 0, notifications: [] });
    await read(people.viewer);
    await read(people.viewer, { ids: [id] });
    await people.setRole(people.viewer, "VIEWER");
    expect((await inbox(people.viewer)).unread).toBe(1);
  });

  it("go with their board", async () => {
    await post(people.owner, { mentions: [people.viewer.id] });
    await api.call("DELETE", `/boards/${boardId}`, people.owner.token);
    expect(await rows()).toEqual(nothing);
    expect(await inbox(people.viewer)).toEqual({ unread: 0, notifications: [] });
  });
});

describe("live", () => {
  const hears = (tab: Tab, count: number) => expect.poll(() => tab.commentMessages, { timeout: 5000 }).toBe(count);

  it("tells everyone who has the board open, but not what the comment says", async () => {
    const tabs = await Promise.all([people.owner, people.commenter, people.viewer].map((person) => connected(api, boardId, person)));
    const other = await setupBoard(api);
    const elsewhere = await connected(api, other.boardId, other.owner);
    const comment = { id: randomUUID() };
    await post(people.owner, comment);
    for (const tab of tabs) await hears(tab, 1);
    // Nothing new.
    await post(people.owner, comment);
    await post(people.viewer);
    await post(people.owner);
    for (const tab of tabs) await hears(tab, 2);
    expect(elsewhere.commentMessages).toBe(0);
  });

  it("sends nothing to tabs from before comments existed, which would take it for something else", async () => {
    const old = openTab(boardId, people.editor.token, true, false);
    await old.connect(api);
    const current = await connected(api, boardId, people.owner);
    await post(people.commenter);
    await hears(current, 1);
    current.edit({ n1: note("n1") });
    await old.shows({ n1: note("n1") });
    expect(old.commentMessages).toBe(0);
    expect(old.role).toBe("EDITOR");
    old.edit({ n2: note("n2") });
    await old.allSaved();
    expect(old.closedWith).toBeUndefined();
  });

  it("comments change neither the document nor undo", async () => {
    const tab = await drawNote("n1");
    const before = await api.db.boardUpdate.count({ where: { boardId } });
    await post(people.editor, { objectId: "n1" });
    await hears(tab, 1);
    expect(await api.db.boardUpdate.count({ where: { boardId } })).toBe(before);
    tab.history.undo();
    await tab.allSaved();
    expect(tab.objects).toEqual({});
    expect(await list(people.owner)).toHaveLength(1);
  });
});
