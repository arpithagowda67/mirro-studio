import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { startApi, type TestApi } from "../../server/test/helpers.ts";
import { boardInDatabase, setupBoard } from "../../server/test/live-helpers.ts";
import { applyJob, isPlanApplied, revertJob, type AiJob } from "../src/canvas/ai.ts";
import { closeEveryone, openCanvas, type Person } from "./live-helpers.ts";

const answers: Record<string, string> = {
  CLUSTER: JSON.stringify({ groups: [{ title: "Theme", refs: ["n1", "n2"] }] }),
  DIAGRAM: JSON.stringify({ title: "D", direction: "down", nodes: [{ id: "1", label: "A", kind: "step" }, { id: "2", label: "B", kind: "data" }], edges: [{ from: "1", to: "2", label: "" }] }),
  SUMMARY: JSON.stringify({ summary: "S", themes: ["T"], decisions: [], actions: [{ task: "Do", owner: "", deadline: "" }] }),
};
let api: TestApi;
let type = "CLUSTER";
beforeAll(async () => {
  api = await startApi(undefined, undefined, undefined, { GEMINI_API_KEY: "fake", AI_IN_API: "true", AI_DAILY_LIMIT: "100000" }, async () => answers[type]!);
});
afterEach(closeEveryone);
afterAll(() => api.stop());

async function setup(kind: AiJob["type"]) {
  type = kind;
  const board = await setupBoard(api);
  const asha = await openCanvas(api, board.boardId, board.editor);
  const olga = await openCanvas(api, board.boardId, board.owner);
  const ids = [asha.add("sticky", 0), asha.add("sticky", 200)];
  asha.type(ids[0]!, "One");
  asha.type(ids[1]!, "Two");
  await asha.allSaved();
  const before = asha.s().objects;
  await olga.shows(before);
  const path = `/boards/${board.boardId}/ai/jobs`;
  const { body } = await api.call("POST", path, board.editor.token, { type, noteIds: ids, prompt: "x" });
  const load = async () => (await api.call("GET", `${path}/${body.job.id}`, board.editor.token)).body.job as AiJob;
  await expect.poll(async () => (await load()).status).toBe("COMPLETED");
  const job = await load();
  return { ...board, asha, olga, ids, before, job, plan: job.result!.plan };
}
const steps = async (people: Person[], objects: unknown) => {
  await people[0]!.allSaved();
  for (const p of people) await p.shows(objects);
};

it.each(["CLUSTER", "DIAGRAM", "SUMMARY"] as const)("puts a %s on everyone's board as one edit that Ctrl+Z takes back", async (kind) => {
  const { asha, olga, before, job, plan, boardId } = await setup(kind);
  expect(applyJob(asha.store, job, plan)).toBe(true);
  const applied = asha.s().objects;
  expect(Object.keys(applied)).toHaveLength(2 + plan.add.length);
  await steps([asha, olga], applied);
  expect(await boardInDatabase(api, boardId)).toEqual(applied);
  // A second click must not add it twice.
  expect(applyJob(asha.store, job, plan)).toBe(false);
  asha.s().undo();
  await steps([asha, olga], before);
  asha.s().redo();
  await steps([asha, olga], applied);
});

it("lets another editor take it back later, but keeps what somebody edited", async () => {
  const { asha, olga, ids, before, job, plan, boardId, owner } = await setup("CLUSTER");
  applyJob(asha.store, job, plan);
  await steps([asha, olga], asha.s().objects);
  asha.leavePage();
  asha.live.close();
  // On a new device, so there is no undo history.
  const later = await openCanvas(api, boardId, owner);
  expect(later.s().canUndo).toBe(false);
  olga.s().edit({ [ids[0]!]: { x: 5000 } });
  await steps([olga, later], olga.s().objects);
  expect(revertJob(later.store, job, plan)).toBe(true);
  await steps([later, olga], { ...before, [ids[0]!]: { ...before[ids[0]!]!, x: 5000, y: plan.move[0]!.to.y } });
  expect(isPlanApplied(job.id, later.s().objects)).toBe(false);
});

it("doesn't let viewers and commenters apply or take back anything", async () => {
  const { asha, job, plan, boardId, viewer, commenter } = await setup("DIAGRAM");
  const readers = [await openCanvas(api, boardId, viewer), await openCanvas(api, boardId, commenter)];
  const before = asha.s().objects;
  for (const reader of readers) expect(applyJob(reader.store, job, plan)).toBe(false);
  applyJob(asha.store, job, plan);
  const applied = asha.s().objects;
  await steps([asha, ...readers], applied);
  for (const reader of readers) expect(revertJob(reader.store, job, plan)).toBe(false);
  // Someone whose page doesn't check: the server refuses, and the board stays as it is.
  readers[0]!.store.setState({ readOnly: false });
  expect(revertJob(readers[0]!.store, job, plan)).toBe(true);
  await readers[0]!.shows(applied);
  expect(await boardInDatabase(api, boardId)).toEqual(applied);
  expect(before).not.toEqual(applied);
});
