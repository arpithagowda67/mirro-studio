import type { BoardPlan, Box, Color } from "@mirro/board";

// Turns what the AI said into places on the board. The AI never decides about coordinates.

type Planned = BoardPlan["add"][number];
interface Spot {
  x: number;
  y: number;
}

const PADDING = 32;
/** Room for a frame's title, on up to two lines. */
const TITLE = 64;
const GAP = 24;

const linesOf = (text: string, perLine: number) =>
  text.split("\n").reduce((lines, line) => lines + Math.max(1, Math.ceil(line.length / perLine)), 0);

/** One frame per group with its notes in a grid, the frames in rows. */
export function clusterPlan(groups: { title: string; notes: (Box & { id: string })[] }[], at: Spot): BoardPlan {
  const plan: BoardPlan = { add: [], move: [] };
  const frames = groups.map(({ title, notes }) => {
    const columns = Math.ceil(Math.sqrt(notes.length));
    const cell = { w: Math.max(...notes.map((n) => n.w)) + GAP, h: Math.max(...notes.map((n) => n.h)) + GAP };
    return {
      title, notes, columns, cell,
      w: Math.max(280, columns * cell.w - GAP + PADDING * 2),
      h: Math.ceil(notes.length / columns) * cell.h - GAP + TITLE + PADDING,
    };
  });
  const area = frames.reduce((sum, f) => sum + f.w * f.h, 0);
  const rowWidth = Math.max(1200, Math.sqrt(area) * 1.6);
  let { x, y } = at;
  let rowHeight = 0;
  for (const frame of frames) {
    if (x > at.x && x + frame.w > at.x + rowWidth) {
      x = at.x;
      y += rowHeight + GAP * 2;
      rowHeight = 0;
    }
    plan.add.push({ type: "frame", x, y, w: frame.w, h: frame.h, text: frame.title, color: "slate" });
    frame.notes.forEach((note, i) => {
      plan.move.push({
        id: note.id,
        from: { x: note.x, y: note.y },
        to: { x: x + PADDING + (i % frame.columns) * frame.cell.w, y: y + TITLE + Math.floor(i / frame.columns) * frame.cell.h },
      });
    });
    x += frame.w + GAP * 2;
    rowHeight = Math.max(rowHeight, frame.h);
  }
  return plan;
}

export interface Diagram {
  title: string;
  direction: "down" | "right";
  nodes: { id: string; label: string; kind: "step" | "decision" | "terminal" | "data" }[];
  edges: { from: string; to: string; label: string }[];
}

const LOOKS: Record<Diagram["nodes"][number]["kind"], { type: "rect" | "ellipse"; color: Color }> = {
  step: { type: "rect", color: "blue" },
  decision: { type: "ellipse", color: "orange" },
  terminal: { type: "ellipse", color: "green" },
  data: { type: "rect", color: "purple" },
};
const LAYER_GAP = 110;
const NODE_GAP = 60;
/** How far apart two arrows between the same shapes run, one each way. */
const LANES = 28;

/** Which layer each node is in: one further than everything that leads to it, not counting loops back. */
function layersOf({ nodes, edges }: Diagram): string[][] {
  const next = new Map(nodes.map((n) => [n.id, [] as string[]]));
  for (const e of edges) next.get(e.from)!.push(e.to);
  const hasIncoming = new Set(edges.map((e) => e.to));
  const state = new Map<string, "open" | "done">();
  const order: string[] = [];
  const forward: [string, string][] = [];
  const visit = (id: string) => {
    state.set(id, "open");
    for (const to of next.get(id)!) {
      if (state.get(to) === "open") continue; // Leads back to where we came from.
      forward.push([id, to]);
      if (!state.has(to)) visit(to);
    }
    state.set(id, "done");
    order.unshift(id);
  };
  for (const n of [...nodes.filter((n) => !hasIncoming.has(n.id)), ...nodes]) if (!state.has(n.id)) visit(n.id);

  const depth = new Map(nodes.map((n) => [n.id, 0]));
  for (const id of order) {
    for (const [from, to] of forward) if (from === id) depth.set(to, Math.max(depth.get(to)!, depth.get(id)! + 1));
  }
  const layers: string[][] = [];
  for (const n of nodes) (layers[depth.get(n.id)!] ??= []).push(n.id);

  // Put each node near what it is connected to in the layer before, so that fewer arrows cross.
  for (let i = 1; i < layers.length; i++) {
    const before = new Map(layers[i - 1]!.map((id, place) => [id, place / layers[i - 1]!.length]));
    const pull = (id: string) => {
      const places = forward.flatMap(([from, to]) => (to === id && before.has(from) ? [before.get(from)!] : []));
      return places.length > 0 ? places.reduce((a, b) => a + b, 0) / places.length : 0.5;
    };
    layers[i] = layers[i]!.map((id) => ({ id, pull: pull(id) })).sort((a, b) => a.pull - b.pull).map((n) => n.id);
  }
  return layers;
}

/**
 * Moves shapes sideways that lie on an arrow between two others, because it would look as if the arrow
 * led to them. Whatever is on the same side in that layer moves along. Very tangled diagrams may keep some.
 */
function clearTheWay(edges: Diagram["edges"], shapes: Map<string, Planned>, layers: Planned[][], down: boolean) {
  const [x, y, w, h] = down ? (["x", "y", "w", "h"] as const) : (["y", "x", "h", "w"] as const);
  const middle = (s: Planned) => ({ side: s[x] + s[w] / 2, depth: s[y] + s[h] / 2 });
  const blocked = () => {
    for (const edge of edges) {
      const [from, to] = [middle(shapes.get(edge.from)!), middle(shapes.get(edge.to)!)];
      const slope = (to.side - from.side) / (to.depth - from.depth);
      for (const layer of layers) {
        for (const shape of layer) {
          const { side, depth } = middle(shape);
          if ((depth - from.depth) * (depth - to.depth) >= 0) continue; // Not between the two.
          const line = from.side + slope * (depth - from.depth);
          const needed = shape[w] / 2 + (Math.abs(slope) * shape[h]) / 2 + 20;
          if (Math.abs(side - line) < needed - 1) return { layer, side, line, needed };
        }
      }
    }
  };
  for (let tries = 0; tries < 60; tries++) {
    const found = blocked();
    if (!found) return;
    const { layer, side, line, needed } = found;
    const direction = side >= line ? 1 : -1;
    const by = line + direction * needed - side;
    for (const shape of layer) if ((middle(shape).side - side) * direction >= 0) shape[x] += by;
  }
}

/** The point where the line from the middle of a shape towards `to` leaves the shape. */
function exitPoint(shape: Planned, to: Spot): Spot {
  const [cx, cy] = [shape.x + shape.w / 2, shape.y + shape.h / 2];
  const [dx, dy] = [to.x - cx, to.y - cy];
  const [rx, ry] = [shape.w / 2 + 4, shape.h / 2 + 4];
  const scale = shape.type === "ellipse" ? 1 / Math.hypot(dx / rx, dy / ry) : Math.min(rx / Math.abs(dx || 1e-9), ry / Math.abs(dy || 1e-9));
  return { x: Math.round(cx + dx * scale), y: Math.round(cy + dy * scale) };
}

const LABEL_HEIGHT = 36;
const labelWidth = (label: string) => label.length * 11 + 16;

/** How far an arrow passes from a box; 0 if it runs through it. */
function distance(box: Box, arrow: Planned): number {
  const steps = Math.ceil(Math.hypot(arrow.w, arrow.h) / 4) + 1;
  let least = Infinity;
  for (let i = 0; i <= steps; i++) {
    const [x, y] = [arrow.x + (arrow.w * i) / steps, arrow.y + (arrow.h * i) / steps];
    least = Math.min(least, Math.hypot(Math.max(box.x - x, 0, x - box.x - box.w), Math.max(box.y - y, 0, y - box.y - box.h)));
  }
  return least;
}

/**
 * The best place for an arrow's label: right beside the arrow, clear of everything else, and nearer to
 * it than to any other arrow. An arrow with one back beside it has its label on the side away from that.
 */
function labelBox(label: string, arrow: Planned, others: Planned[], taken: Box[], paired: boolean, down: boolean): Box {
  const [w, h] = [labelWidth(label), LABEL_HEIGHT];
  const length = Math.hypot(arrow.w, arrow.h) || 1;
  const right = { x: -arrow.h / length, y: arrow.w / length };
  const left = { x: -right.x, y: -right.y };
  // Otherwise preferably to the right of an arrow that goes down, and above one that goes sideways.
  const rightFirst = down ? right.x > 0 : right.y < 0;
  const sides = paired ? [right] : rightFirst ? [right, left] : [left, right];
  let best: { box: Box; cost: number } | undefined;
  for (const side of sides) {
    // Just far enough that no corner of the label touches the arrow.
    const away = (Math.abs(side.x) * w + Math.abs(side.y) * h) / 2 + 8;
    for (const part of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
      const box = {
        x: Math.round(arrow.x + arrow.w * part + side.x * away - w / 2),
        y: Math.round(arrow.y + arrow.h * part + side.y * away - h / 2),
        w, h,
      };
      const own = distance(box, arrow);
      const cost =
        others.reduce((sum, other) => sum + (distance(box, other) <= own + 4 ? 1 : 0), 0) +
        taken.reduce((sum, o) => sum + (box.x < o.x + o.w && o.x < box.x + w && box.y < o.y + o.h && o.y < box.y + h ? 1 : 0), 0);
      if (!best || cost < best.cost) best = { box, cost };
    }
  }
  return best!.box;
}

/** Shapes in layers with arrows between them, all in one frame. */
export function diagramPlan(diagram: Diagram, at: Spot): BoardPlan {
  const down = diagram.direction === "down";
  const shapes = new Map<string, Planned>();
  for (const { id, label, kind } of diagram.nodes) {
    const look = LOOKS[kind];
    const round = look.type === "ellipse";
    const h = round ? linesOf(label, 15) * 32 + 40 : linesOf(label, 19) * 22 + 44;
    shapes.set(id, { ...look, x: 0, y: 0, w: round ? 230 : 210, h: Math.max(round ? 100 : 80, h), text: label });
  }
  // "Along" is the direction the layers follow each other in, "across" is the other one.
  const [along, across] = down ? (["h", "w"] as const) : (["w", "h"] as const);
  const layers = layersOf(diagram).map((ids) => ids.map((id) => shapes.get(id)!));
  const widthOf = (layer: Planned[]) => layer.reduce((sum, s) => sum + s[across], 0) + NODE_GAP * (layer.length - 1);
  const widest = Math.max(...layers.map(widthOf));
  // Arrows to the right need room for their label between two layers.
  const gap = down ? LAYER_GAP : Math.max(LAYER_GAP, ...diagram.edges.map((e) => labelWidth(e.label) + 50));
  let position = 0;
  for (const layer of layers) {
    const depth = Math.max(...layer.map((s) => s[along]));
    let side = (widest - widthOf(layer)) / 2;
    for (const shape of layer) {
      const [a, b] = [position + (depth - shape[along]) / 2, side];
      [shape.x, shape.y] = down ? [b, a] : [a, b];
      side += shape[across] + NODE_GAP;
    }
    position += depth + gap;
  }
  clearTheWay(diagram.edges, shapes, layers, down);
  const [left, top] = [Math.min(...[...shapes.values()].map((s) => s.x)), Math.min(...[...shapes.values()].map((s) => s.y))];
  for (const shape of shapes.values()) {
    shape.x = Math.round(at.x + PADDING + shape.x - left);
    shape.y = Math.round(at.y + TITLE + shape.y - top);
  }

  const arrows: Planned[] = [];
  const middle = (s: Planned) => ({ x: s.x + s.w / 2, y: s.y + s.h / 2 });
  const isPaired = ({ from, to }: Diagram["edges"][number]) => diagram.edges.some((e) => e.from === to && e.to === from);
  for (const edge of diagram.edges) {
    const { from, to } = edge;
    const [a, b] = [shapes.get(from)!, shapes.get(to)!];
    const [start, end] = [exitPoint(a, middle(b)), exitPoint(b, middle(a))];
    if (isPaired(edge)) {
      // To its own right-hand side, so the arrow back runs beside it.
      const length = Math.hypot(end.x - start.x, end.y - start.y) || 1;
      const aside = { x: Math.round((-(end.y - start.y) / length) * (LANES / 2)), y: Math.round(((end.x - start.x) / length) * (LANES / 2)) };
      for (const point of [start, end]) (point.x += aside.x), (point.y += aside.y);
    }
    arrows.push({ type: "connector", x: start.x, y: start.y, w: end.x - start.x, h: end.y - start.y, text: "", color: "slate" });
  }
  // Only now, because a label has to keep clear of all arrows.
  const labels: Planned[] = [];
  diagram.edges.forEach((edge, i) => {
    if (!edge.label) return;
    const arrow = arrows[i]!;
    const box = labelBox(edge.label, arrow, arrows.filter((a) => a !== arrow), [...shapes.values(), ...labels], isPaired(edge), down);
    labels.push({ type: "text", ...box, text: edge.label, color: "slate" });
  });
  const contents = [...arrows, ...shapes.values(), ...labels];
  // A label may stick out to the left.
  const over = Math.max(0, at.x + 16 - Math.min(...contents.map((o) => Math.min(o.x, o.x + o.w))));
  for (const o of contents) o.x += over;
  const right = Math.max(at.x + 280, ...contents.map((o) => Math.max(o.x, o.x + o.w)));
  const bottom = Math.max(...contents.map((o) => Math.max(o.y, o.y + o.h)));
  const frame: Planned = {
    type: "frame", x: at.x, y: at.y, w: right - at.x + PADDING, h: bottom - at.y + PADDING, text: diagram.title, color: "slate",
  };
  return { add: [frame, ...contents], move: [] };
}

/** The summary as text and one sticky note per action item, in one frame. */
export function summaryPlan(text: string, actions: string[], at: Spot): BoardPlan {
  const [columns, size] = [3, 200];
  const width = columns * (size + GAP) - GAP;
  const height = linesOf(text, 58) * 28 + 8;
  const add: Planned[] = [{ type: "text", x: at.x + PADDING, y: at.y + TITLE, w: width, h: height, text, color: "slate" }];
  const noteHeight = Math.max(size, ...actions.map((a) => linesOf(a, 17) * 25 + 32));
  const top = at.y + TITLE + height + GAP;
  actions.forEach((action, i) =>
    add.push({
      type: "sticky", x: at.x + PADDING + (i % columns) * (size + GAP), y: top + Math.floor(i / columns) * (noteHeight + GAP),
      w: size, h: noteHeight, text: action, color: "green",
    }),
  );
  const bottom = Math.max(...add.map((o) => o.y + o.h));
  return {
    add: [{ type: "frame", x: at.x, y: at.y, w: width + PADDING * 2, h: bottom - at.y + PADDING, text: "Board summary", color: "slate" }, ...add],
    move: [],
  };
}
