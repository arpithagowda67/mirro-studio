import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useStore } from "zustand";
import { Button, Dialog } from "../components/ui.tsx";
import { useSession } from "../lib/session.ts";
import type { LiveBoard, LiveState } from "./live.ts";
import { OldCopyNotice } from "./OldCopyNotice.tsx";
import { describeLost, lostText, putBack, type LostItem, type Report } from "./recovery.ts";
import { useCanvas, useCanvasStore } from "./store.ts";
import { when } from "./versions.ts";

export const things = (count: number) => `${count} object${count === 1 ? "" : "s"}`;

export function CopyText({ text, action = "Copy the unsaved text" }: { text: string; action?: string }) {
  const [label, setLabel] = useState(action);
  if (!text) return null;
  return (
    <Button
      variant="secondary"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => setLabel("Copied"),
          () => setLabel("Copying is blocked by the browser"),
        )
      }
    >
      {label}
    </Button>
  );
}

function statusText({ connected, unsaved, kept, editable }: LiveState): string {
  if (!connected) {
    return unsaved
      ? kept
        ? "Connection lost. Reconnecting… Your latest changes are kept in this browser and sent when you are back."
        : "Connection lost. Reconnecting… Keep this tab open: your latest changes aren't saved yet."
      : "Connection lost. Reconnecting…";
  }
  if (!editable) return "View only";
  return unsaved ? "Saving…" : "All changes saved";
}

/** Always visible in the corner: whether edits are reaching the server. */
export function LiveStatus({ live }: { live: LiveBoard }) {
  const state = useStore(live.state);
  const hint = useCanvas((s) => s.hint);
  return (
    <div className="pointer-events-none absolute top-3 left-3 max-w-[45%] space-y-1 text-xs sm:left-4">
      <p role="status" className={`w-fit rounded-lg bg-white/80 px-2 py-1 ${state.connected ? "text-muted" : "text-red-700"}`}>
        {statusText(state)}
      </p>
      {hint && (
        <p role="status" className="w-fit rounded-lg bg-navy px-2 py-1 text-white">
          {hint}
        </p>
      )}
    </div>
  );
}

export function Notice({ role = "status", children }: { role?: "status" | "alert"; children: ReactNode }) {
  return (
    <div role={role} className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-line bg-white px-3 py-2 text-sm shadow-lg">
      {children}
    </div>
  );
}

interface BoardNoticesProps {
  live: LiveBoard;
  boardId: string;
  storageKey: string;
  /** Shows an earlier version. Not given to people who may not see the history. */
  onShowVersion?: (id: string) => void;
}

/** Messages the user has to see and can put away: refused edits, a restore, what it replaced, and an old copy in this browser. */
export function BoardNotices({ live, boardId, storageKey, onShowVersion }: BoardNoticesProps) {
  const { refusal, restored } = useStore(live.state);
  return (
    <div className="pointer-events-none absolute top-3 right-3 flex w-80 max-w-[50%] flex-col gap-2">
      {refusal && (
        <Notice role="alert">
          <p>
            {refusal.reason === "readOnly"
              ? "You can no longer edit this board, so your latest changes weren't saved."
              : "The server couldn't accept your latest changes, so they were removed."}{" "}
            {refusal.count > 0 && `This affects ${things(refusal.count)}. `}
            The board now shows what is saved. Undo starts afresh.
          </p>
          <CopyText text={refusal.text} />
          <Button variant="secondary" onClick={live.dismissRefusal}>
            OK
          </Button>
        </Notice>
      )}
      {restored && (
        <Notice>
          <p className="break-words">
            {restored.by ?? "Someone"} restored the board to how it was {when(restored.to)}. Undo starts afresh.
          </p>
          {onShowVersion && (
            <Button variant="secondary" onClick={() => onShowVersion(restored.id)}>
              See the board from before
            </Button>
          )}
          <Button variant="secondary" onClick={live.dismissRestored}>
            OK
          </Button>
        </Notice>
      )}
      <RecoveryNotice live={live} />
      <OldCopyNotice live={live} boardId={boardId} storageKey={storageKey} />
    </div>
  );
}

/** Tells of changes that a restore has replaced. It stays until the user has put every report away. */
function RecoveryNotice({ live }: { live: LiveBoard }) {
  const { reports, onlyHere } = useStore(live.recovery.state);
  const [open, setOpen] = useState(false);
  if (reports.length === 0) return null;
  const count = new Set(reports.flatMap(({ items }) => items.map(({ object }) => object.id))).size;
  return (
    <>
      <Notice role="alert">
        <p>
          A restore replaced changes of yours that weren't saved yet, on {things(count)}. They are kept here until you dismiss them.
          {onlyHere && <strong> This browser can't store them, so keep this tab open until you have copied or put back what you need.</strong>}
        </p>
        <Button variant="secondary" onClick={() => setOpen(true)}>
          Review my changes
        </Button>
      </Notice>
      {open && (
        // The notices around it let clicks through to the canvas.
        <div className="pointer-events-auto contents">
          <Dialog title="Your replaced changes" onClose={() => setOpen(false)}>
            <p className="mb-4 text-sm text-muted">
              The board shows the restored version. Nothing here goes back onto it unless you choose to. Undo takes it off again.
            </p>
            <div className="max-h-[60vh] space-y-5 overflow-y-auto">
              {reports.map((report) => (
                <ReportView key={report.id} live={live} report={report} />
              ))}
            </div>
          </Dialog>
        </div>
      )}
    </>
  );
}

function ReportView({ live, report }: { live: LiveBoard; report: Report }) {
  const store = useCanvasStore();
  const objects = useCanvas((s) => s.objects);
  const readOnly = useCanvas((s) => s.readOnly);
  function bringBack(item: LostItem) {
    const changes = putBack(item, store.getState().objects);
    if (changes) store.getState().edit(changes);
    live.recovery.markDone(report.id, item.object.id);
  }
  return (
    <section aria-label={`Replaced ${when(report.at)}`} className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-40 flex-1 text-sm font-medium break-words">
          {report.by ?? "Someone"} restored the board to how it was {when(report.to)}. Noticed {when(report.at)}.
        </h3>
        <CopyText text={lostText(report.items)} action="Copy all text" />
        <Button variant="secondary" onClick={() => live.recovery.dismiss(report.id)}>
          Dismiss
        </Button>
      </div>
      <ul className="space-y-2">
        {report.items.map((item) => {
          const { object, lost, done } = item;
          const gone = !objects[object.id] && lost !== "deleted";
          return (
            <li key={object.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line p-3 text-sm">
              <div className="min-w-40 flex-1">
                <p className="line-clamp-3 break-words whitespace-pre-wrap">{object.text.trim() || `(${typeNames[object.type]} without text)`}</p>
                <p className="text-xs text-muted">
                  Replaced: {describeLost(item)}
                  {lost.includes("x") || lost.includes("y") ? ` · was at ${Math.round(object.x)}, ${Math.round(object.y)}` : ""}
                  {lost.includes("w") || lost.includes("h") ? ` · size was ${Math.round(Math.abs(object.w))} × ${Math.round(Math.abs(object.h))}` : ""}
                  {lost.includes("color") ? ` · was ${object.color}` : ""}
                  {gone && !done && " · no longer on the board, comes back as a new object"}
                </p>
              </div>
              {lost.includes("text") && <CopyText text={object.text} action="Copy text" />}
              {done ? (
                <span role="status" className="text-xs text-muted">
                  Put back
                </span>
              ) : (
                <Button variant="secondary" disabled={readOnly} title={readOnly ? "You can only view this board now" : undefined} onClick={() => bringBack(item)}>
                  {lost === "deleted" ? "Delete it again" : "Put back"}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const typeNames: Record<LostItem["object"]["type"], string> = {
  sticky: "sticky note", text: "text", rect: "rectangle", ellipse: "ellipse", connector: "line", frame: "frame",
};

const endings: Record<NonNullable<LiveState["ended"]>, { title: string; text: string }> = {
  signedOut: { title: "You've been signed out", text: "Your sign-in has expired or was ended. Sign in again to go on." },
  noAccess: { title: "You can't open this board any more", text: "It was deleted, or your access was removed." },
  broken: { title: "This board can't be opened right now", text: "The server keeps refusing the connection. Reload the page to try again." },
};

/** Takes the place of the canvas when there is no point in reconnecting. */
export function BoardEnded({ live, ended }: { live: LiveBoard; ended: NonNullable<LiveState["ended"]> }) {
  const [text] = useState(live.unsavedText);
  const replaced = useStore(live.recovery.state, ({ reports }) => lostText(reports.flatMap(({ items }) => items)));
  const signOut = useSession((s) => s.signOut);
  return (
    <div role="alert" className="mx-auto max-w-lg space-y-4 px-6 py-16">
      <h2 className="text-lg font-semibold">{endings[ended].title}</h2>
      <p className="text-sm text-muted">
        {endings[ended].text}
        {text && " Your latest changes weren't saved. You can still copy their text."}
        {replaced && " A restore had also replaced some text of yours. You can copy that too."}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <CopyText text={text} />
        <CopyText text={replaced} action="Copy the replaced text" />
        {ended === "signedOut" && <Button onClick={signOut}>Sign in</Button>}
        {ended === "broken" && <Button onClick={() => location.reload()}>Reload</Button>}
        <Link to="/" className="text-sm underline underline-offset-4">
          Back to dashboard
        </Link>
      </div>
    </div>
  );
}
