import { ChevronLeft, LayoutGrid, MessageSquareWarning, ScrollText, Sparkles, Workflow, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import type { BoardPlan } from "@mirro/board";
import { Button, ErrorNote, inputClass, Loading } from "../components/ui.tsx";
import { api, ApiError, errorMessage } from "../lib/api.ts";
import { canComment, type Role } from "../lib/roles.ts";
import {
  applyJob, isActive, isPlanApplied, pointComment, pointCommentId, pointNames, revertJob,
  type AiJob, type ClusterResult, type CritiqueResult, type DiagramResult, type NewAiJob, type SummaryResult,
} from "./ai.ts";
import { addComment, commentNews, listComments } from "./comments.ts";
import { boundsOf, boundsOfAll } from "./geometry.ts";
import { PALETTE } from "./palette.ts";
import { useCanvas, useCanvasStore } from "./store.ts";

const POLL_MS = 1500;
/** The most notes the server groups at once. */
const MAX_NOTES = 100;
const names: Record<AiJob["type"], string> = { CLUSTER: "Grouped notes", DIAGRAM: "Diagram", SUMMARY: "Board summary", CRITIQUE: "Board critique" };

/** The jobs of this board. Asks again and again while one is being worked on, and not otherwise. */
function useJobs(boardId: string) {
  const path = `/boards/${boardId}/ai/jobs`;
  const [data, setData] = useState<{ available: boolean; jobs: AiJob[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const loaded = await api<{ available: boolean; jobs: AiJob[] }>(path, "GET", undefined, signal);
        if (signal?.aborted) return;
        setData(loaded);
        setError(null);
      } catch (err) {
        if (!signal?.aborted) setError(errorMessage(err));
      }
    },
    [path],
  );
  const active = !!data?.jobs.some(isActive);
  useEffect(() => {
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const next = async () => {
      await load(stop.signal);
      if (active && !stop.signal.aborted) timer = setTimeout(next, POLL_MS);
    };
    void next();
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [load, active]);

  async function start(request: NewAiJob): Promise<string> {
    const { job } = await api<{ job: AiJob }>(path, "POST", request);
    setData((d) => d && { ...d, jobs: [job, ...d.jobs.filter((j) => j.id !== job.id)] });
    return job.id;
  }
  return { data, error, start, reload: load };
}

interface BoardInfo {
  boardId: string;
  role: Role | null;
}

/** Opens the AI panel beside the canvas, which stays usable meanwhile. */
export function AiAssistant({ onShowComments, ...board }: BoardInfo & { onShowComments(): void }) {
  const [open, setOpen] = useState(false);
  if (open) return <AiPanel {...board} onShowComments={onShowComments} onClose={() => setOpen(false)} />;
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      className="absolute top-16 right-3 flex items-center gap-2 rounded-xl bg-brand px-3 py-2 text-sm font-medium text-white shadow-md hover:bg-brand-deep sm:top-auto sm:right-auto sm:bottom-4 sm:left-4"
    >
      <Sparkles size={16} aria-hidden /> AI
    </button>
  );
}

function AiPanel({ boardId, role, onShowComments, onClose }: BoardInfo & { onShowComments(): void; onClose(): void }) {
  const { data, error, start, reload } = useJobs(boardId);
  const [shownId, setShownId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const objects = useCanvas((s) => s.objects);
  const selected = useCanvas((s) => s.selected);
  const readOnly = useCanvas((s) => s.readOnly);
  const canvas = useCanvasStore();

  const isNote = (id: string) => objects[id]?.type === "sticky" && !!objects[id].text.trim();
  const notes = selected.filter(isNote);
  const allNotes = Object.keys(objects).filter(isNote);
  const jobs = data?.jobs ?? [];
  const shown = jobs.find((job) => job.id === shownId);
  const busy = sending || jobs.some((job) => job.mine && isActive(job));
  const canAsk = !!data?.available && role !== null && role !== "VIEWER";

  async function ask(request: NewAiJob) {
    setSending(true);
    setFailure(null);
    try {
      setShownId(await start(request));
    } catch (err) {
      setFailure(errorMessage(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <section
      aria-label="AI assistant"
      className="absolute inset-y-2 right-2 z-10 flex w-88 max-w-[calc(100%-1rem)] flex-col rounded-2xl border border-line bg-white shadow-xl"
    >
      <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        {shown ? (
          <button type="button" onClick={() => setShownId(null)} className="-ml-1 flex items-center gap-1 rounded-lg p-1 text-sm font-medium hover:bg-paper">
            <ChevronLeft size={16} aria-hidden /> Back
          </button>
        ) : (
          <h2 className="flex items-center gap-2 font-semibold">
            <Sparkles size={16} aria-hidden /> AI assistant
          </h2>
        )}
        <button type="button" aria-label="Close AI assistant" onClick={onClose} className="rounded-lg p-1 hover:bg-paper">
          <X size={18} aria-hidden />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
        {error && (
          <div className="space-y-2">
            <ErrorNote>{error}</ErrorNote>
            <Button variant="secondary" onClick={() => void reload()}>
              Try again
            </Button>
          </div>
        )}
        {!data && !error && <Loading />}
        {data && shown?.type === "CRITIQUE" && shown.result ? (
          <Critique key={shown.id} jobId={shown.id} result={shown.result} boardId={boardId} role={role} onShowComments={onShowComments} />
        ) : (
          data && shown && <JobView job={shown} />
        )}
        {data && !shown && (
          <>
            {!data.available && <p className="rounded-lg bg-paper px-3 py-2 text-sm text-muted">The AI features aren't set up on this server.</p>}
            {data.available && role === "VIEWER" && <p className="text-sm text-muted">As a viewer you can read results, but not ask the AI.</p>}
            <ErrorNote>{failure}</ErrorNote>
            {canAsk && !readOnly && (
              <Feature icon={<LayoutGrid size={16} aria-hidden />} title="Group sticky notes">
                <p className="text-sm text-muted">
                  {allNotes.length < 2
                    ? "First add at least two sticky notes with text."
                    : notes.length === 0
                      ? "Select the notes to group: hold Shift and click each one."
                      : notes.length === 1
                        ? "1 note selected. Hold Shift and click at least one more."
                        : `${notes.length} sticky notes selected.`}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button disabled={notes.length < 2 || busy} onClick={() => void ask({ type: "CLUSTER", noteIds: notes })}>
                    Group selected notes
                  </Button>
                  {allNotes.length > 1 && allNotes.length <= MAX_NOTES && notes.length < allNotes.length && (
                    <Button variant="secondary" onClick={() => canvas.getState().select(allNotes)}>
                      Select all notes
                    </Button>
                  )}
                </div>
              </Feature>
            )}
            {canAsk && (
              <Feature icon={<ScrollText size={16} aria-hidden />} title="Summarize the board">
                <p className="text-sm text-muted">Themes, decisions and action items from the text on the board.</p>
                <Button disabled={busy} onClick={() => void ask({ type: "SUMMARY" })}>
                  Summarize
                </Button>
              </Feature>
            )}
            {canAsk && (
              <Feature icon={<MessageSquareWarning size={16} aria-hidden />} title="Critique this board">
                <p className="text-sm text-muted">Unclear ideas, gaps, contradictions, risks and overlaps. You choose what becomes a comment.</p>
                <Button disabled={busy} onClick={() => void ask({ type: "CRITIQUE" })}>
                  Critique this board
                </Button>
              </Feature>
            )}
            {canAsk && !readOnly && (
              <Feature icon={<Workflow size={16} aria-hidden />} title="Text to diagram">
                <textarea
                  aria-label="Describe the diagram"
                  rows={3}
                  maxLength={2000}
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  placeholder="Draw the architecture of a URL shortener"
                  className={`${inputClass} resize-y`}
                />
                <Button disabled={!prompt.trim() || busy} onClick={() => void ask({ type: "DIAGRAM", prompt })}>
                  Draw diagram
                </Button>
              </Feature>
            )}
            {jobs.length > 0 && (
              <Feature title="Recent results">
                <ul className="-mx-2">
                  {jobs.map((job) => (
                    <li key={job.id}>
                      <button type="button" onClick={() => setShownId(job.id)} className="w-full rounded-lg px-2 py-1.5 text-left text-sm hover:bg-paper">
                        <span className="font-medium">{names[job.type]}</span>
                        <span className="block text-xs text-muted">
                          {isActive(job) ? "Working…" : job.status === "FAILED" ? "Failed" : isPlanApplied(job.id, objects) ? "On the board" : "Ready"} ·{" "}
                          {job.mine ? "You" : (job.by ?? "Former member")} · {new Date(job.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </Feature>
            )}
          </>
        )}
      </div>
      <p className="border-t border-line px-4 py-2 text-xs text-muted">
        The text you use is sent to Google Gemini's free service, which may use it to improve its products. AI can be wrong, so check the results.
      </p>
    </section>
  );
}

function Feature({ icon, title, children }: { icon?: ReactNode; title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        {icon} {title}
      </h3>
      {children}
    </section>
  );
}

function JobView({ job }: { job: AiJob }) {
  if (isActive(job)) {
    const step = job.status === "PENDING" ? "Waiting for its turn…" : job.progress < 80 ? "The AI is thinking…" : "Checking the answer…";
    return (
      <div className="space-y-2">
        <h3 className="font-semibold">{names[job.type]}</h3>
        <div role="progressbar" aria-label={names[job.type]} aria-valuenow={job.progress} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded-full bg-paper">
          <div className="h-full animate-pulse rounded-full bg-brand transition-[width] duration-700" style={{ width: `${Math.max(6, job.progress)}%` }} />
        </div>
        <p role="status" className="text-sm text-muted">
          {step} You can keep working on the board.
        </p>
      </div>
    );
  }
  if (job.status === "FAILED" || !job.result) return <ErrorNote>{job.error ?? "Something went wrong. Please try again."}</ErrorNote>;
  if (job.type === "CRITIQUE") return null;
  return (
    <div className="space-y-4">
      <h3 className="font-semibold">{names[job.type]}</h3>
      <Actions job={job} plan={job.result.plan} />
      {job.type === "CLUSTER" && <Groups result={job.result} />}
      {job.type === "DIAGRAM" && <Diagram result={job.result} />}
      {job.type === "SUMMARY" && <Summary result={job.result} />}
    </div>
  );
}

/** Applying is always the user's decision, and any editor can take it back later. */
function Actions({ job, plan }: { job: AiJob; plan: BoardPlan }) {
  const store = useCanvasStore();
  const objects = useCanvas((s) => s.objects);
  const readOnly = useCanvas((s) => s.readOnly);
  const [problem, setProblem] = useState<string | null>(null);
  const applied = useMemo(() => isPlanApplied(job.id, objects), [job.id, objects]);
  if (readOnly) return applied ? <p className="text-sm text-muted">This is on the board.</p> : null;
  return (
    <div className="space-y-2">
      {applied ? (
        <>
          <p role="status" className="text-sm text-muted">
            On the board, for everyone. Undo keeps anything that was edited since.
          </p>
          <Button
            variant="secondary"
            onClick={() => setProblem(revertJob(store, job, plan) ? null : "Everything has been edited since, so there is nothing to take back.")}
          >
            Undo this AI change
          </Button>
        </>
      ) : (
        <>
          <p className="text-sm text-muted">Nothing has changed yet. Review this first.</p>
          <Button onClick={() => setProblem(applyJob(store, job, plan) ? null : "The notes are no longer on the board.")}>
            {job.type === "CLUSTER" ? "Apply to board" : "Add to board"}
          </Button>
        </>
      )}
      <ErrorNote>{problem}</ErrorNote>
    </div>
  );
}

function Groups({ result }: { result: ClusterResult }) {
  const list = (notes: { id: string; text: string }[]) => (
    <ul className="list-disc space-y-0.5 pl-5 text-sm break-words">
      {notes.map((note) => (
        <li key={note.id}>{note.text}</li>
      ))}
    </ul>
  );
  return (
    <div className="space-y-3">
      {result.groups.map((group, i) => (
        <section key={i} className="rounded-lg border border-line p-3">
          <h4 className="mb-1 text-sm font-semibold break-words">{group.title}</h4>
          {list(group.notes)}
        </section>
      ))}
      {result.ungrouped.length > 0 && (
        <section className="p-3">
          <h4 className="mb-1 text-sm font-semibold">Not grouped (these stay where they are)</h4>
          {list(result.ungrouped)}
        </section>
      )}
    </div>
  );
}

function Diagram({ result }: { result: DiagramResult }) {
  const box = boundsOfAll(result.plan.add)!;
  const label = (id: string) => result.nodes.find((node) => node.id === id)?.label;
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-semibold break-words">{result.title}</h4>
      <svg role="img" aria-label={`Preview: ${result.title}`} viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} className="max-h-96 w-full rounded-lg border border-line bg-paper">
        {result.plan.add.map((o, i) => {
          const { fill, ink } = PALETTE[o.color];
          const { x, y, w, h } = boundsOf(o);
          if (o.type === "connector") return <line key={i} x1={o.x} y1={o.y} x2={o.x + o.w} y2={o.y + o.h} stroke={ink} strokeWidth={4} />;
          if (o.type === "rect") return <rect key={i} x={x} y={y} width={w} height={h} rx={8} fill={fill} stroke={ink} strokeWidth={3} />;
          if (o.type === "ellipse") return <ellipse key={i} cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} fill={fill} stroke={ink} strokeWidth={3} />;
          return null;
        })}
      </svg>
      <ul className="list-disc space-y-0.5 pl-5 text-sm break-words">
        {result.edges.map((edge, i) => (
          <li key={i}>
            {label(edge.from)} → {label(edge.to)}
            {edge.label && ` (${edge.label})`}
          </li>
        ))}
        {result.nodes
          .filter((node) => !result.edges.some((edge) => edge.from === node.id || edge.to === node.id))
          .map((node) => (
            <li key={node.id}>{node.label}</li>
          ))}
      </ul>
    </div>
  );
}

function Summary({ result }: { result: SummaryResult }) {
  const section = (title: string, texts: string[], none: string) => (
    <section>
      <h4 className="mb-1 text-sm font-semibold">{title}</h4>
      {texts.length === 0 && <p className="text-sm text-muted">{none}</p>}
      <ul className="list-disc space-y-0.5 pl-5 text-sm break-words">
        {texts.map((text, i) => (
          <li key={i}>{text}</li>
        ))}
      </ul>
    </section>
  );
  return (
    <div className="space-y-3">
      <Coverage {...result} />
      <p className="text-sm break-words">{result.summary}</p>
      {section("Themes", result.themes, "None found.")}
      {section("Decisions", result.decisions, "The board states none.")}
      <section>
        <h4 className="mb-1 text-sm font-semibold">Action items</h4>
        {result.actions.length === 0 && <p className="text-sm text-muted">The board states none.</p>}
        <ul className="space-y-2 text-sm break-words">
          {result.actions.map((action, i) => (
            <li key={i} className="rounded-lg border border-line p-2">
              {action.task}
              <span className="block text-xs text-muted">
                Owner: {action.owner ?? "not stated"} · Deadline: {action.deadline ?? "not stated"}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Coverage({ read, total }: { read: number; total: number }) {
  if (read >= total) return null;
  return (
    <p className="rounded-lg bg-paper px-3 py-2 text-sm">
      The board has too much text for one request. This covers {read} of {total} objects with text.
    </p>
  );
}

/** Feedback to read. A point becomes a comment only if someone ticks it and then presses the button. */
function Critique({ jobId, result, boardId, role, onShowComments }: BoardInfo & { jobId: string; result: CritiqueResult; onShowComments(): void }) {
  const store = useCanvasStore();
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const [posted, setPosted] = useState<ReadonlySet<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const mayComment = role !== null && canComment(role);

  // What anyone has posted from here, now or before, so that it isn't offered again.
  const news = useStore(commentNews);
  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      const there = new Set((await listComments(boardId, stop.signal)).map(({ id }) => id));
      const ids = await Promise.all(result.points.map((_, i) => pointCommentId(jobId, i)));
      if (!stop.signal.aborted) setPosted((now) => new Set([...now, ...ids.flatMap((id, i) => (there.has(id) ? [i] : []))]));
    })().catch(() => {}); // Only a convenience: the server never stores the same point twice.
    return () => stop.abort();
  }, [boardId, jobId, result, news]);

  const waiting = [...chosen].filter((i) => !posted.has(i)).sort((a, b) => a - b);
  async function post() {
    setBusy(true);
    setProblem(null);
    try {
      for (const i of waiting) {
        try {
          await addComment(boardId, await pointCommentId(jobId, i), pointComment(result.points[i]!, store.getState().objects));
        } catch (err) {
          // Somebody else has just added this point, so there is nothing left to do.
          if (!(err instanceof ApiError && err.status === 409)) throw err;
        }
        setPosted((now) => new Set([...now, i]));
      }
    } catch (err) {
      setProblem(`Not all comments were added. ${errorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  }
  function toggle(i: number) {
    const next = new Set(chosen);
    if (!next.delete(i)) next.add(i);
    setChosen(next);
  }

  return (
    <div className="space-y-3">
      <h3 className="font-semibold">{names.CRITIQUE}</h3>
      <Coverage {...result} />
      <p className="text-sm break-words">{result.overview}</p>
      {result.points.length === 0 ? (
        <p className="text-sm text-muted">The AI has no remarks on this board.</p>
      ) : (
        mayComment && <p className="text-sm text-muted">Tick what you want to add as comments. Nothing on the board changes.</p>
      )}
      <ul className="space-y-2">
        {result.points.map((point, i) => (
          <li key={i}>
            <label className="flex gap-2 rounded-lg border border-line p-3 text-sm has-checked:border-navy">
              {mayComment && !posted.has(i) && (
                <input type="checkbox" checked={chosen.has(i)} disabled={busy} onChange={() => toggle(i)} className="mt-0.5 size-4 shrink-0 accent-navy" />
              )}
              <span className="min-w-0 break-words">
                <span className="font-semibold">{pointNames[point.kind]}</span>
                {posted.has(i) && <span className="text-xs text-muted"> · Added as a comment</span>}
                <span className="block">{point.text}</span>
                {point.objects.length > 0 && <span className="mt-1 block text-xs text-muted">About: {point.objects.map(({ text }) => `“${text}”`).join(", ")}</span>}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {/* If only the answer got lost, the comment turns out to be there after all. */}
      <ErrorNote>{waiting.length > 0 && problem}</ErrorNote>
      <div className="flex flex-wrap gap-2">
        {mayComment && result.points.length > posted.size && (
          <Button busy={busy} disabled={waiting.length === 0} onClick={() => void post()}>
            {waiting.length === 0 ? "Add as comments" : waiting.length === 1 ? "Add 1 comment" : `Add ${waiting.length} comments`}
          </Button>
        )}
        {posted.size > 0 && (
          <Button variant="secondary" onClick={onShowComments}>
            Show comments
          </Button>
        )}
      </div>
    </div>
  );
}
