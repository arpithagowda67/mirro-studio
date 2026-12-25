import { applyPlan, isPlanApplied, revertPlan, type BoardPlan } from "@mirro/board";
import { fitViewport, boundsOfAll } from "./geometry.ts";
import type { CanvasStore } from "./store.ts";

interface NoteText {
  id: string;
  text: string;
}
export interface ClusterResult {
  groups: { title: string; notes: NoteText[] }[];
  ungrouped: NoteText[];
  plan: BoardPlan;
}
export interface DiagramResult {
  title: string;
  nodes: { id: string; label: string; kind: string }[];
  edges: { from: string; to: string; label: string }[];
  plan: BoardPlan;
}
export interface SummaryResult {
  summary: string;
  themes: string[];
  decisions: string[];
  actions: { task: string; owner: string | null; deadline: string | null }[];
  read: number;
  total: number;
  plan: BoardPlan;
}

interface JobBase {
  id: string;
  status: "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED";
  progress: number;
  error: string | null;
  createdAt: string;
  by: string | null;
  mine: boolean;
}
/** `result` is there once the job is completed. */
export type AiJob = JobBase &
  ({ type: "CLUSTER"; result: ClusterResult | null } | { type: "DIAGRAM"; result: DiagramResult | null } | { type: "SUMMARY"; result: SummaryResult | null });

export type NewAiJob = { type: "CLUSTER"; noteIds: string[] } | { type: "DIAGRAM"; prompt: string } | { type: "SUMMARY" };

/** How much of the canvas the open AI panel covers, in pixels. */
const PANEL_WIDTH = 360;

export const isActive = (job: AiJob) => job.status === "PENDING" || job.status === "PROCESSING";

/**
 * Puts a reviewed proposal on the board as one undo step, through the same shared document as any
 * other edit, and shows it. False if there was nothing left to change or the user may not edit.
 */
export function applyJob(store: CanvasStore, job: { id: string }, plan: BoardPlan): boolean {
  const s = store.getState();
  if (s.readOnly || isPlanApplied(job.id, s.objects)) return false;
  const changes = applyPlan(job.id, plan, s.objects, Math.random().toString(36).slice(2, 10) || "0");
  const ids = Object.keys(changes);
  if (ids.length === 0) return false;
  s.setTool("select");
  s.edit(changes);
  const placed = ids.flatMap((id) => store.getState().objects[id] ?? []);
  // Beside the panel, if there is room for both.
  const free = s.screen.w - PANEL_WIDTH;
  store.setState({ selected: [], viewport: fitViewport(boundsOfAll(placed), { w: free > 400 ? free : s.screen.w, h: s.screen.h }) });
  return true;
}

/** Takes a proposal back that somebody applied, however long ago. Whatever was changed since stays. */
export function revertJob(store: CanvasStore, job: { id: string }, plan: BoardPlan): boolean {
  const s = store.getState();
  const changes = revertPlan(job.id, plan, s.objects);
  if (s.readOnly || Object.keys(changes).length === 0) return false;
  s.edit(changes);
  return true;
}

export { isPlanApplied };
