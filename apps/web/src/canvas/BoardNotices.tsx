import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useStore } from "zustand";
import { Button } from "../components/ui.tsx";
import { useSession } from "../lib/session.ts";
import type { LiveBoard, LiveState } from "./live.ts";
import { OldCopyNotice } from "./OldCopyNotice.tsx";
import { useCanvas } from "./store.ts";

export const things = (count: number) => `${count} object${count === 1 ? "" : "s"}`;

function CopyText({ text }: { text: string }) {
  const [label, setLabel] = useState("Copy the unsaved text");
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

function statusText({ connected, unsaved, editable }: LiveState): string {
  if (!connected) {
    return unsaved
      ? "Connection lost. Reconnecting… Keep this tab open: your latest changes aren't saved yet."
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

/** Messages the user has to see and can put away: refused edits, and an old copy in this browser. */
export function BoardNotices({ live, boardId, storageKey }: { live: LiveBoard; boardId: string; storageKey: string }) {
  const refusal = useStore(live.state, (s) => s.refusal);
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
      <OldCopyNotice live={live} boardId={boardId} storageKey={storageKey} />
    </div>
  );
}

const endings: Record<NonNullable<LiveState["ended"]>, { title: string; text: string }> = {
  signedOut: { title: "You've been signed out", text: "Your sign-in has expired or was ended. Sign in again to go on." },
  noAccess: { title: "You can't open this board any more", text: "It was deleted, or your access was removed." },
  broken: { title: "This board can't be opened right now", text: "The server keeps refusing the connection. Reload the page to try again." },
};

/** Takes the place of the canvas when there is no point in reconnecting. */
export function BoardEnded({ live, ended }: { live: LiveBoard; ended: NonNullable<LiveState["ended"]> }) {
  const [text] = useState(live.unsavedText);
  const signOut = useSession((s) => s.signOut);
  return (
    <div role="alert" className="mx-auto max-w-lg space-y-4 px-6 py-16">
      <h2 className="text-lg font-semibold">{endings[ended].title}</h2>
      <p className="text-sm text-muted">
        {endings[ended].text}
        {text && " Your latest changes weren't saved. You can still copy their text."}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <CopyText text={text} />
        {ended === "signedOut" && <Button onClick={signOut}>Sign in</Button>}
        {ended === "broken" && <Button onClick={() => location.reload()}>Reload</Button>}
        <Link to="/" className="text-sm underline underline-offset-4">
          Back to dashboard
        </Link>
      </div>
    </div>
  );
}
