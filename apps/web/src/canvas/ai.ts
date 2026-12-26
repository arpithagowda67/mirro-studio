import { applyPlan, isPlanApplied, revertPlan, type BoardPlan } from "@mirro/board";
import type { NewComment } from "./comments.ts";
import { fitViewport, boundsOfAll } from "./geometry.ts";
import type { CanvasStore } from "./store.ts";
import type { Objects } from "./types.ts";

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

export type PointKind = "unclear" | "missing" | "contradiction" | "risk" | "duplicate" | "improvement" | "question";
export interface CritiquePoint {
  kind: PointKind;
  text: string;
  /** What it is about. Empty if it is about the whole board. */
  objects: NoteText[];
}
export interface CritiqueResult {
  overview: string;
  points: CritiquePoint[];
  read: number;
  total: number;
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
  ({ type: "CLUSTER"; result: ClusterResult | null } | { type: "DIAGRAM"; result: DiagramResult | null } | { type: "SUMMARY"; result: SummaryResult | null } | { type: "CRITIQUE"; result: CritiqueResult | null });

export type NewAiJob = { type: "CLUSTER"; noteIds: string[] } | { type: "DIAGRAM"; prompt: string } | { type: "SUMMARY" } | { type: "CRITIQUE" };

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

export const pointNames: Record<PointKind, string> = {
  unclear: "Unclear", missing: "Missing", contradiction: "Contradiction", risk: "Risk", duplicate: "Overlap", improvement: "Suggestion", question: "Open question",
};

/** The comment for a point somebody approved, on the first thing it is about that is still on the board. */
export function pointComment(point: CritiquePoint, objects: Objects): NewComment {
  const target = point.objects.find(({ id }) => objects[id]);
  const others = point.objects.filter((o) => o !== target).map(({ text }) => `“${text}”`);
  const about = others.length > 0 ? `\n${target ? "Also about" : "About"}: ${others.join(", ")}` : "";
  return { objectId: target?.id ?? null, body: `AI critique, ${pointNames[point.kind].toLowerCase()}: ${point.text}${about}`.slice(0, 2000), mentions: [] };
}

/**
 * The ID of the comment for a point. It is the same for everyone, and the database holds each ID only
 * once. So a point is posted once, even if two people approve it at the same moment.
 */
export async function pointCommentId(jobId: string, index: number): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${jobId}:${index}`)));
  // The marks of a UUID that was made from a hash.
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  return Array.from(bytes.slice(0, 16), (b, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + b.toString(16).padStart(2, "0")).join("");
}

export { isPlanApplied };
