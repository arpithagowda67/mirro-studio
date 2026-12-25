import { expect, it } from "vitest";
import type { BoardPlan } from "@mirro/board";
import { diagramPlan, type Diagram } from "../src/layout.ts";

type Planned = BoardPlan["add"][number];
type Edge = [from: string, to: string, label?: string];

const make = (direction: Diagram["direction"], edges: Edge[], kinds: Record<string, Diagram["nodes"][number]["kind"]> = {}): Diagram => ({
  title: "T", direction,
  nodes: [...new Set(edges.flatMap(([from, to]) => [from, to]))].map((id) => ({ id, label: id, kind: kinds[id] ?? "step" })),
  edges: edges.map(([from, to, label = ""]) => ({ from, to, label })),
});

/** How far a label's box is from an arrow; 0 if the arrow runs through it. */
function distance(label: Planned, arrow: Planned) {
  let least = Infinity;
  for (let t = 0; t <= 1; t += 0.002) {
    const [x, y] = [arrow.x + arrow.w * t, arrow.y + arrow.h * t];
    least = Math.min(least, Math.hypot(Math.max(label.x - x, 0, x - label.x - label.w), Math.max(label.y - y, 0, y - label.y - label.h)));
  }
  return least;
}

/** Each label is beside its own arrow, on no arrow, shape or other label, and nearer to its own than to any other. */
function check(diagram: Diagram) {
  const { add } = diagramPlan(diagram, { x: 0, y: 0 });
  const arrows = add.filter((o) => o.type === "connector");
  const labels = add.filter((o) => o.type === "text");
  const shapes = add.filter((o) => o.type === "rect" || o.type === "ellipse");
  const labelled = diagram.edges.flatMap((edge, i) => (edge.label ? [{ text: edge.label, arrow: arrows[i]! }] : []));
  expect(labels.map((l) => l.text)).toEqual(labelled.map((l) => l.text));
  labels.forEach((label, i) => {
    const own = distance(label, labelled[i]!.arrow);
    expect(own, `${label.text} touches its arrow`).toBeGreaterThan(0);
    expect(own, `${label.text} is far from its arrow`).toBeLessThan(16);
    for (const arrow of arrows) if (arrow !== labelled[i]!.arrow) expect(distance(label, arrow), `${label.text} at another arrow`).toBeGreaterThan(own);
    for (const o of [...shapes, ...labels]) {
      if (o !== label) expect(label.x < o.x + o.w && o.x < label.x + label.w && label.y < o.y + o.h && o.y < label.y + label.h, `${label.text} on ${o.text}`).toBe(false);
    }
  });
}

// The answer of the real Gemini test, where "No" was drawn on the arrow in the other direction.
const order: Edge[] = [["Start Checkout", "Process Payment"], ["Process Payment", "Payment Successful?"], ["Payment Successful?", "Process Payment", "No"], ["Payment Successful?", "Reserve Stock", "Yes"], ["Reserve Stock", "Pack Order"]];

for (const direction of ["down", "right"] as const) {
  it(`going ${direction}: puts the label of a loop beside the arrow back`, () =>
    check(make(direction, order, { "Payment Successful?": "decision", "Start Checkout": "terminal", "Reserve Stock": "data" })));
  it(`going ${direction}: keeps the labels of two opposite arrows apart`, () =>
    check(make(direction, [["a", "b", "request"], ["b", "a", "a longer answer"], ["b", "c", "x"]])));
  it(`going ${direction}: labels a decision's slanted arrows`, () =>
    check(make(direction, [["s", "d"], ["d", "x", "Yes"], ["d", "y", "No"], ["y", "d", "Again"]], { d: "decision" })));
}
