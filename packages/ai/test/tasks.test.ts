import { expect, it } from "vitest";
import type { CanvasObject, Objects } from "@mirro/board";
import { buildJob, openTask, type JobResults } from "../src/index.ts";

const object = (id: string, fields: Partial<CanvasObject> = {}): CanvasObject => ({
  id, type: "sticky", x: 0, y: 0, w: 200, h: 200, z: 1, text: id, color: "yellow", ...fields,
});
const board = (...objects: CanvasObject[]): Objects => Object.fromEntries(objects.map((o) => [o.id, o]));
const stored = (input: unknown): unknown => JSON.parse(JSON.stringify(input));

const notes = board(object("a", { text: "Login fails" }), object("b", { text: "Add dark mode", x: 300 }), object("c", { text: "Lunch?", x: 600 }));
const clusterTask = (ids = ["a", "b", "c"]) => openTask("CLUSTER", stored(buildJob({ type: "CLUSTER", noteIds: ids }, notes, 1000)));
const overlaps = (a: CanvasObject | any, b: any) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

it("groups notes by short references and ignores ones that don't exist or repeat", () => {
  const task = clusterTask();
  expect(task.request.data).not.toContain('"a"');
  const result = task.finish(JSON.stringify({ groups: [{ title: " Bugs ", refs: ["n1", "n9"] }, { title: "Ideas", refs: ["n1", "n2"] }, { title: "Empty", refs: ["n7"] }] })) as JobResults["CLUSTER"];
  expect(result.groups).toEqual([
    { title: "Bugs", notes: [{ id: "a", text: "Login fails" }] },
    { title: "Ideas", notes: [{ id: "b", text: "Add dark mode" }] },
  ]);
  expect(result.ungrouped).toEqual([{ id: "c", text: "Lunch?" }]);
  // Each moved note lies inside its frame, to the right of everything that was there.
  for (const [i, move] of result.plan.move.entries()) {
    const frame = result.plan.add[i]!;
    expect(move.to.x).toBeGreaterThan(frame.x);
    expect(move.to.x + 200).toBeLessThan(frame.x + frame.w);
    expect(move.to.y + 200).toBeLessThan(frame.y + frame.h);
    expect(frame.x).toBeGreaterThan(800);
  }
});

it.each(["", "sorry", "null", "[]", "{}", '{"groups":[]}', '{"groups":[{"title":"","refs":["n1"]}]}', '{"groups":[{"title":"X","refs":["n99"]}]}', '{"groups":"n1"}'])(
  "refuses the grouping %j",
  (answer) => expect(() => clusterTask().finish(answer)).toThrow(/Nothing was changed|no useful answer/),
);

it("needs two notes with text, and not too much of it", () => {
  const mixed = board(object("a"), object("blank", { text: "  " }), object("r", { type: "rect" }));
  expect(() => buildJob({ type: "CLUSTER", noteIds: ["a", "a", "blank", "r", "gone", "__proto__"] }, mixed, 1000)).toThrow(/at least two/);
  expect(() => buildJob({ type: "CLUSTER", noteIds: ["a", "b"] }, notes, 5)).toThrow(/too much text/);
});

const diagramTask = () => openTask("DIAGRAM", stored(buildJob({ type: "DIAGRAM", prompt: "URL shortener" }, {}, 1000)));
const node = (id: string, kind = "step", label = `Label ${id}`) => ({ id, label, kind });

it.each(["down", "right"])("lays out a diagram with a loop going %s, without overlaps", (direction) => {
  const answer = {
    title: "Flow", direction,
    nodes: [node("s", "terminal"), node("a"), node("d", "decision", "Is the short link already in the cache or not?"), node("x", "data"), node("y"), node("lonely")],
    edges: [["s", "a"], ["a", "d"], ["d", "x", "Yes"], ["d", "y", "No"], ["y", "a"], ["d", "x", "Yes"], ["a", "a"], ["a", "ghost"]].map(([from, to, label = ""]) => ({ from, to, label })),
  };
  const { plan, edges } = diagramTask().finish(JSON.stringify(answer)) as JobResults["DIAGRAM"];
  expect(edges).toHaveLength(5);
  // No arrow passes through a shape that it doesn't belong to.
  const named = Object.fromEntries(plan.add.filter((o) => o.text).map((o) => [o.text, o]));
  const middle = (id: string) => {
    const s = named[answer.nodes.find((n) => n.id === id)!.label]!;
    return { x: s.x + s.w / 2, y: s.y + s.h / 2 };
  };
  for (const { from, to } of edges) {
    const [a, b] = [middle(from), middle(to)];
    for (const n of answer.nodes.filter((n) => n.id !== from && n.id !== to)) {
      const s = named[n.label]!;
      for (let t = 0; t <= 1; t += 0.01) {
        const [x, y] = [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t];
        expect(x > s.x && x < s.x + s.w && y > s.y && y < s.y + s.h, `${from}-${to} through ${n.id}`).toBe(false);
      }
    }
  }
  const [frame, ...rest] = plan.add;
  const shapes = rest.filter((o) => o.type === "rect" || o.type === "ellipse");
  expect(frame!.type).toBe("frame");
  expect(shapes).toHaveLength(6);
  expect(rest.filter((o) => o.type === "connector")).toHaveLength(5);
  expect(rest.filter((o) => o.type === "text").map((o) => o.text)).toEqual(["Yes", "No"]);
  for (const a of shapes) {
    for (const b of shapes) if (a !== b) expect(overlaps(a, b)).toBe(false);
    expect(a.x > frame!.x && a.y > frame!.y && a.x + a.w < frame!.x + frame!.w && a.y + a.h < frame!.y + frame!.h).toBe(true);
  }
  expect(plan.add.every((o) => [o.x, o.y, o.w, o.h].every(Number.isInteger))).toBe(true);
});

it("refuses a diagram without shapes, with too many, or with ambiguous ones", () => {
  const wrap = (nodes: unknown[]) => JSON.stringify({ title: "T", direction: "down", nodes, edges: [] });
  for (const nodes of [[], Array.from({ length: 31 }, (_, i) => node(`${i}`)), [node("a"), node("a")], [{ ...node("a"), kind: "script" }]]) {
    expect(() => diagramTask().finish(wrap(nodes))).toThrow(/Nothing was changed/);
  }
});

it("keeps only owners and deadlines that the board states", () => {
  const items = board(object("frame", { type: "frame", text: "Next steps", w: 900, h: 900 }), object("a", { x: 50, y: 50, text: "Asha fixes the login by Friday" }));
  const task = openTask("SUMMARY", stored(buildJob({ type: "SUMMARY" }, items, 1000)));
  expect(JSON.parse(task.request.data).items[1]).toEqual({ kind: "sticky", frame: "Next steps", text: "Asha fixes the login by Friday" });
  const result = task.finish(JSON.stringify({
    summary: "Work on login.", themes: ["Login", ""], decisions: [],
    actions: [{ task: "Fix login", owner: "asha", deadline: "Friday" }, { task: "Test", owner: "Ben", deadline: "2027-01-01" }, { task: "Ship", owner: "", deadline: "" }],
  })) as JobResults["SUMMARY"];
  expect(result.actions).toEqual([
    { task: "Fix login", owner: "asha", deadline: "Friday" }, { task: "Test", owner: null, deadline: null }, { task: "Ship", owner: null, deadline: null },
  ]);
  expect(result.themes).toEqual(["Login"]);
  expect(result.plan.add.map((o) => o.type)).toEqual(["frame", "text", "sticky", "sticky", "sticky"]);
});

it("needs text to summarize, and says how much of a very full board it read", () => {
  expect(() => buildJob({ type: "SUMMARY" }, {}, 1000)).toThrow(/no text on this board/);
  expect(() => buildJob({ type: "SUMMARY" }, board(object("a", { text: " " })), 1000)).toThrow(/no text on this board/);
  const full = board(...Array.from({ length: 10 }, (_, i) => object(`o${i}`, { text: "x".repeat(100), y: i })));
  expect(buildJob({ type: "SUMMARY" }, full, 450)).toMatchObject({ items: { length: 4 }, total: 10 });
});

it("removes characters that the database can't store", () => {
  const odd = board(object("a", { text: "one\0" }), object("b", { text: "two \ud83d" }));
  expect(JSON.stringify(buildJob({ type: "CLUSTER", noteIds: ["a", "b"] }, odd, 1000))).not.toMatch(/\\u0000|\\ud83d/);
});

const plans = board(
  object("a", { text: "Launch in March" }), object("b", { text: "Launch in June", x: 300 }), object("c", { text: "Cheaper shipping", x: 600 }), object("blank", { text: " ", x: 900 }),
);
const critiqueTask = () => openTask("CRITIQUE", stored(buildJob({ type: "CRITIQUE" }, plans, 1000)));
const point = (kind: string, text: string, refs: string[] = []) => ({ kind, text, refs });

it("turns a critique into points about real objects, with nothing that could change the board", () => {
  const task = critiqueTask();
  expect(JSON.parse(task.request.data).items).toEqual([
    { ref: "n1", kind: "sticky", text: "Launch in March" }, { ref: "n2", kind: "sticky", text: "Launch in June" }, { ref: "n3", kind: "sticky", text: "Cheaper shipping" },
  ]);
  const result = task.finish(JSON.stringify({
    overview: " A plan  with two dates. ",
    points: [
      point("contradiction", "Two launch dates. Agree on one.", ["n1", "n2", "n2", "n9"]),
      point("contradiction", "Contradicts nothing", ["n1", "n77"]),
      point("question", "Who pays for shipping?", ["n3"]),
      point("question", "Who pays for shipping?", ["n3"]),
      point("missing", "Nobody has thought about returns.", ["n42"]),
      point("risk", "  "),
    ],
  }));
  expect(result).toEqual({
    overview: "A plan with two dates.",
    points: [
      { kind: "contradiction", text: "Two launch dates. Agree on one.", objects: [{ id: "a", text: "Launch in March" }, { id: "b", text: "Launch in June" }] },
      { kind: "question", text: "Who pays for shipping?", objects: [{ id: "c", text: "Cheaper shipping" }] },
      { kind: "missing", text: "Nobody has thought about returns.", objects: [] },
    ],
    read: 3, total: 3,
  });
  const many = task.finish(JSON.stringify({ overview: "O", points: Array.from({ length: 40 }, (_, i) => point("risk", `Risk ${i}`)) })) as JobResults["CRITIQUE"];
  expect(many.points).toHaveLength(12);
  expect(task.finish('{"overview":"Fine as it is.","points":[]}')).toMatchObject({ points: [] });
});

it.each(["", "Looks good!", "null", "{}", '{"overview":"","points":[]}', '{"overview":"O"}', '{"overview":"O","points":[{"kind":"praise","text":"T","refs":[]}]}', '{"overview":"O","points":[{"kind":"risk","text":"T"}]}'])(
  "refuses the critique %j",
  (answer) => expect(() => critiqueTask().finish(answer)).toThrow(/Nothing was changed/),
);

it("critiques only boards with text, and no more of it than allowed", () => {
  expect(() => buildJob({ type: "CRITIQUE" }, board(object("a", { text: "" })), 1000)).toThrow(/no text on this board to critique/);
  expect(buildJob({ type: "CRITIQUE" }, plans, 30)).toMatchObject({ items: { length: 2 }, total: 3 });
});
