import type { Box, CanvasObject, Changes, Objects } from "./types.ts";

/** What an AI job proposes for the board. It changes nothing until someone applies it. */
export interface BoardPlan {
  /** New objects, from back to front. They get their ID and stacking order when they are applied. */
  add: Omit<CanvasObject, "id" | "z">[];
  /** Objects to move, and where they were when the plan was made. */
  move: { id: string; from: { x: number; y: number }; to: { x: number; y: number } }[];
}

export const PLAN_GAP = 80;
/** Objects further out than this are ignored when looking for room, so that a plan always stays within what a board can store. */
const FAR_OUT = 1e8;

const boxOf = ({ x, y, w, h }: Box): Box => ({ x: Math.min(x, x + w), y: Math.min(y, y + h), w: Math.abs(w), h: Math.abs(h) });
const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The top left corner of the free space to the right of everything on the board. */
export function freeSpot(objects: Iterable<Box>): { x: number; y: number } {
  const boxes = [...objects].map(boxOf).filter((b) => Math.max(Math.abs(b.x), Math.abs(b.y), Math.abs(b.x + b.w)) < FAR_OUT);
  if (boxes.length === 0) return { x: 0, y: 0 };
  return {
    x: Math.ceil(boxes.reduce((right, b) => Math.max(right, b.x + b.w), -Infinity)) + PLAN_GAP,
    y: Math.round(boxes.reduce((top, b) => Math.min(top, b.y), Infinity)),
  };
}

// The ID of an applied object says which job it is from, how far the plan was shifted, and which object
// of the plan it is. So everyone on the board can recognise the change and take it back, at any time.
const idOf = (jobId: string, shift: number, run: string, index: number) => `ai-${jobId}-${shift}-${run}-${index}`;
const ID = /^ai-([0-9a-f-]{36})-(\d+)-([0-9a-z]+)-(\d+)$/;

function appliedObjects(jobId: string, objects: Objects) {
  return Object.values(objects).flatMap((object) => {
    const [, job, shift, , index] = ID.exec(object.id) ?? [];
    return job === jobId ? [{ object, shift: Number(shift), index: Number(index) }] : [];
  });
}

/** Whether something that this job added is on the board. */
export const isPlanApplied = (jobId: string, objects: Objects) => appliedObjects(jobId, objects).length > 0;

/**
 * The edit that puts a plan on the board, to be made as one undo step. `run` makes the new IDs unique,
 * so a plan can be applied again after an undo. Empty if everything the plan would move is gone.
 */
export function applyPlan(jobId: string, plan: BoardPlan, objects: Objects, run: string): Changes {
  const moves = plan.move.filter((move) => objects[move.id]);
  if (plan.move.length > 0 && moves.length === 0) return {};
  // Something may have been put there since the plan was made.
  const moving = new Set(moves.map((move) => move.id));
  const others = Object.values(objects).filter((o) => !moving.has(o.id));
  const taken = plan.add.some((planned) => others.some((o) => overlap(boxOf(planned), boxOf(o))));
  const left = plan.add.reduce((min, o) => Math.min(min, boxOf(o).x), Infinity);
  const shift = taken ? Math.max(0, Math.ceil(freeSpot(others).x - left)) : 0;
  const top = others.reduce((max, o) => Math.max(max, o.z), 0);

  const changes: Changes = {};
  plan.add.forEach((planned, index) => {
    const id = idOf(jobId, shift, run, index);
    changes[id] = { ...planned, id, x: planned.x + shift, z: Math.min(top + index + 1, 1e9) };
  });
  for (const { id, to } of moves) changes[id] = { x: to.x + shift, y: to.y };
  return changes;
}

/**
 * The edit that takes an applied plan back. Anyone who may edit the board can make it, on any device.
 * Whatever somebody has changed since stays: an added object they edited, or a note they moved on.
 */
export function revertPlan(jobId: string, plan: BoardPlan, objects: Objects): Changes {
  const changes: Changes = {};
  const applied = appliedObjects(jobId, objects);
  for (const { object, shift, index } of applied) {
    const planned = plan.add[index];
    const untouched =
      planned && object.x === planned.x + shift && object.y === planned.y && object.w === planned.w && object.h === planned.h &&
      object.text === planned.text && object.color === planned.color;
    if (untouched) changes[object.id] = null;
  }
  for (const shift of new Set(applied.map((o) => o.shift))) {
    for (const { id, from, to } of plan.move) {
      const object = objects[id];
      if (object && object.x === to.x + shift && object.y === to.y) changes[id] = { ...from };
    }
  }
  return changes;
}
