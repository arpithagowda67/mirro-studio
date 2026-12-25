import { MessageSquare, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import { Avatar, Button, ErrorNote, inputClass, Loading } from "../components/ui.tsx";
import { ApiError, errorMessage } from "../lib/api.ts";
import { canComment, type Role } from "../lib/roles.ts";
import { useLoad } from "../lib/useLoad.ts";
import { useSubmit } from "../lib/useSubmit.ts";
import {
  addComment, describeObject, LIST_LIMIT, listComments, matching, mentionsIn, openMention, type Comment, type Member, type NewComment,
} from "./comments.ts";
import { boundsOf } from "./geometry.ts";
import type { LiveBoard } from "./live.ts";
import { useCanvas, useCanvasStore } from "./store.ts";
import { when } from "./versions.ts";

interface CommentsPanelProps {
  boardId: string;
  userId: string;
  role: Role | null;
  live: LiveBoard;
  /** A comment to go to, from a notification. */
  goTo: string | null;
  /** Called when that has been done. */
  onArrived(): void;
  onClose(): void;
}

/** The comments of the board, or only those on the selected object. The canvas stays usable beside it. */
export function CommentsPanel({ boardId, userId, role, live, goTo, onArrived, onClose }: CommentsPanelProps) {
  const store = useCanvasStore();
  const objects = useCanvas((s) => s.objects);
  const selected = useCanvas((s) => s.selected);
  const target = selected.length === 1 ? objects[selected[0]!] : undefined;
  const { comments, error, load } = useComments(boardId, live);
  const [marked, setMarked] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const shown = target ? comments?.filter(({ objectId }) => objectId === target.id) : comments;

  /** Selects what a comment is about and brings it into view. */
  const show = useCallback(
    ({ objectId }: Comment) => {
      const { objects, viewport: v, screen, select } = store.getState();
      const object = objectId === null ? undefined : objects[objectId];
      select(object ? [object.id] : []);
      if (!object) return;
      const box = boundsOf(object);
      // In the middle of what the panel leaves free: the left part, or the upper part on a phone.
      const phone = screen.w < 640;
      const [w, h] = phone ? [screen.w, screen.h * 0.4] : [screen.w - 336, screen.h];
      store.setState({ viewport: { ...v, x: w / 2 - (box.x + box.w / 2) * v.zoom, y: h / 2 - (box.y + box.h / 2) * v.zoom } });
    },
    [store],
  );

  useEffect(() => {
    if (!goTo || !comments) return;
    const comment = comments.find(({ id }) => id === goTo);
    // It may have been written after this list was loaded. The list loads again when that is heard of.
    if (!comment) return;
    show(comment);
    setMarked(comment.id);
    onArrived();
  }, [goTo, comments, show, onArrived]);

  const last = shown?.at(-1)?.id;
  // The newest is at the bottom, and the one asked for may be anywhere.
  useEffect(() => {
    const items = [...(list.current?.children ?? [])] as HTMLElement[];
    (items.find((item) => item.dataset.commentId === marked) ?? items.at(-1))?.scrollIntoView({ block: "nearest" });
  }, [last, marked, target?.id]);

  return (
    <section
      aria-label="Comments"
      className="absolute inset-y-2 right-2 z-10 flex w-80 flex-col rounded-2xl border border-line bg-white shadow-xl max-sm:top-[42%] max-sm:left-2 max-sm:w-auto"
    >
      <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3 max-sm:py-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <MessageSquare size={16} aria-hidden /> Comments
        </h2>
        <button type="button" aria-label="Close comments" onClick={onClose} className="rounded-lg p-1 hover:bg-paper">
          <X size={18} aria-hidden />
        </button>
      </header>
      {target && (
        <p className="flex items-center justify-between gap-2 border-b border-line bg-paper px-4 py-2 text-xs">
          <span className="min-w-0 truncate">On: {describeObject(target)}</span>
          <button type="button" onClick={() => store.getState().select([])} className="shrink-0 underline underline-offset-2">
            Show all
          </button>
        </p>
      )}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {error && (
          <div className="space-y-2">
            <ErrorNote>{error}</ErrorNote>
            <Button variant="secondary" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        )}
        {!comments && !error && <Loading />}
        {shown?.length === 0 && <p className="text-sm text-muted">{target ? "No comments on this object yet." : "No comments yet."}</p>}
        {comments?.length === LIST_LIMIT && <p className="text-xs text-muted">Only the latest {LIST_LIMIT} comments are shown.</p>}
        <ul ref={list} className="space-y-3">
          {shown?.map((comment) => {
            const object = comment.objectId === null ? undefined : objects[comment.objectId];
            return (
              <li
                key={comment.id}
                data-comment-id={comment.id}
                className={`rounded-lg border p-3 text-sm ${comment.id === marked ? "border-navy bg-paper" : "border-line"}`}
              >
                <div className="flex items-center gap-2">
                  <Avatar name={comment.author.name} color={comment.author.color} />
                  <div className="min-w-0">
                    <p className="truncate font-medium">{comment.author.name}</p>
                    <p className="text-xs text-muted">{when(comment.createdAt)}</p>
                  </div>
                </div>
                <p className="mt-2 break-words whitespace-pre-wrap">
                  <Body comment={comment} />
                </p>
                {!target &&
                  comment.objectId !== null &&
                  (object ? (
                    <button type="button" onClick={() => show(comment)} className="mt-2 block max-w-full truncate text-xs text-muted underline underline-offset-2">
                      {describeObject(object)}
                    </button>
                  ) : (
                    <p className="mt-2 text-xs text-muted italic">Object deleted</p>
                  ))}
              </li>
            );
          })}
        </ul>
      </div>
      {role && canComment(role) ? (
        <CommentForm boardId={boardId} userId={userId} objectId={target?.id ?? null} onAdded={load} />
      ) : (
        <p className="border-t border-line px-4 py-3 text-xs text-muted">You can read comments. Writing them takes the role of a commenter.</p>
      )}
    </section>
  );
}

/** Loads the comments, and again whenever there may be new ones. */
function useComments(boardId: string, live: LiveBoard) {
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Answers can overtake each other. Only one that was asked for later may replace what is shown.
  const asked = useRef(0);
  const shown = useRef(0);
  const load = useCallback(async () => {
    const turn = ++asked.current;
    try {
      const loaded = await listComments(boardId);
      if (turn < shown.current) return;
      shown.current = turn;
      setComments(loaded);
      setError(null);
    } catch (err) {
      if (turn === asked.current) setError(errorMessage(err));
    }
  }, [boardId]);
  const news = useStore(live.state, (s) => s.commentNews);
  // Nothing is heard while disconnected, so look again afterwards.
  const connected = useStore(live.state, (s) => s.connected);
  useEffect(() => {
    if (connected) void load();
  }, [load, news, connected]);
  return { comments, error, load };
}

/** The text with the names of the people mentioned standing out. */
function Body({ comment: { body, mentions } }: { comment: Comment }) {
  const names = mentions.map(({ name }) => `@${name}`).sort((a, b) => b.length - a.length);
  if (names.length === 0) return body;
  const pattern = new RegExp(`(${names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  // Every second part is one of the names.
  return body.split(pattern).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part));
}

interface CommentFormProps {
  boardId: string;
  userId: string;
  objectId: string | null;
  onAdded(): Promise<void>;
}

function CommentForm({ boardId, userId, objectId, onAdded }: CommentFormProps) {
  const { lastData, error: membersError, reload } = useLoad<{ members: Member[] }>(`/boards/${boardId}/members`);
  const others = useMemo(() => lastData?.members.filter(({ id }) => id !== userId) ?? [], [lastData, userId]);
  const [body, setBody] = useState("");
  const [cursor, setCursor] = useState(0);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState(0);
  /** Where the @ is whose list was closed with Escape. */
  const [closedAt, setClosedAt] = useState<number | null>(null);
  const { busy, error, submit } = useSubmit();
  const input = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  /** Where the cursor belongs after a name was put in. */
  const cursorAfterPick = useRef<number | null>(null);
  /** Stays the same while the same comment is tried again, so that it can't be posted twice. */
  const attempt = useRef({ content: "", id: "" });

  const mention = openMention(body, cursor);
  const options = mention && mention.start !== closedAt ? matching(others, mention.query) : [];
  // Once a name is complete there is nothing left to choose, unless several people share it.
  const complete = options.length === 1 && options[0]!.name.toLowerCase() === mention?.query.trim().toLowerCase();
  const choices = complete ? [] : options;
  const current = Math.min(active, choices.length - 1);
  const mentioned = mentionsIn(body, others, picked);

  function pick(member: Member) {
    if (!mention) return;
    const before = `${body.slice(0, mention.start)}@${member.name} `;
    const after = body.slice(cursor).replace(/^ /, "");
    setBody(before + after);
    setCursor(before.length);
    setPicked(new Set([...picked, member.id]));
    setClosedAt(mention.start);
    cursorAfterPick.current = before.length;
  }
  // Putting the new text in moves the cursor to its end. Move it back before the next key can arrive.
  // After every render, because choosing between people with the same name may not change the text.
  useLayoutEffect(() => {
    const at = cursorAfterPick.current;
    cursorAfterPick.current = null;
    if (at !== null) input.current?.setSelectionRange(at, at);
  });

  const send = () =>
    submit(async () => {
      const comment: NewComment = { objectId, body: body.trim(), mentions: mentioned.map(({ id }) => id) };
      const content = JSON.stringify(comment);
      if (attempt.current.content !== content) attempt.current = { content, id: crypto.randomUUID() };
      try {
        await addComment(boardId, attempt.current.id, comment);
      } catch (err) {
        // Someone mentioned may have lost access since the names were loaded.
        if (err instanceof ApiError && err.status === 422) reload();
        throw err;
      }
      attempt.current = { content: "", id: "" };
      setBody("");
      setCursor(0);
      setPicked(new Set());
      setClosedAt(null);
      await onAdded();
    });

  function onKeyDown(event: KeyboardEvent) {
    // Enter also ends a word in languages that are typed with an input method.
    if (event.nativeEvent.isComposing) return;
    if (choices.length > 0) {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (step) setActive((current + step + choices.length) % choices.length);
      else if (event.key === "Enter" || event.key === "Tab") pick(choices[current]!);
      else if (event.key === "Escape") setClosedAt(mention!.start);
      else return;
      event.preventDefault();
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && body.trim() && !busy) {
      event.preventDefault();
      void send();
    }
  }

  return (
    <form
      className="relative space-y-2 border-t border-line p-4 max-sm:p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      {choices.length > 0 && (
        <ul id={listId} role="listbox" aria-label="People to mention" className="absolute right-4 bottom-full left-4 -mb-3 overflow-hidden rounded-lg border border-line bg-white shadow-lg">
          {choices.map((member, i) => (
            <li
              key={member.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === current}
              // Before the click takes the focus away from the text.
              onPointerDown={(event) => {
                event.preventDefault();
                pick(member);
              }}
              className={`cursor-pointer px-3 py-2 text-sm ${i === current ? "bg-paper" : ""}`}
            >
              <span className="block truncate font-medium">{member.name}</span>
              <span className="block truncate text-xs text-muted">{member.email}</span>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={input}
        aria-label={objectId ? "Comment on the selected object" : "Comment on the board"}
        placeholder={objectId ? "Comment on this object. @ mentions someone" : "Comment on the board, or select an object first. @ mentions someone"}
        aria-autocomplete="list"
        aria-controls={choices.length > 0 ? listId : undefined}
        aria-activedescendant={choices.length > 0 ? `${listId}-${current}` : undefined}
        rows={3}
        maxLength={2000}
        value={body}
        disabled={busy}
        onChange={(event) => {
          setBody(event.target.value);
          setCursor(event.target.selectionStart);
          setActive(0);
          if (closedAt !== null && event.target.value[closedAt] !== "@") setClosedAt(null);
        }}
        onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
        onKeyDown={onKeyDown}
        className={`${inputClass} resize-none max-sm:h-14`}
      />
      {mentioned.length > 0 && <p className="text-xs break-words text-muted">Will be notified: {mentioned.map(({ name }) => name).join(", ")}</p>}
      <ErrorNote>{error ?? (membersError && `The names for @ could not be loaded. ${membersError}`)}</ErrorNote>
      <Button type="submit" className="w-full" busy={busy} disabled={!body.trim()}>
        {objectId ? "Comment on this object" : "Comment on the board"}
      </Button>
    </form>
  );
}
