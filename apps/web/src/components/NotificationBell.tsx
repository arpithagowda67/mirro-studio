import { Bell } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useStore } from "zustand";
import { commentNews, listNotifications, markRead, type Notification } from "../canvas/comments.ts";
import { when } from "../canvas/versions.ts";
import { errorMessage } from "../lib/api.ts";
import { Avatar, ErrorNote } from "./ui.tsx";

const POLL_MS = 30_000;
/** A page that is opening has more urgent things to load. */
const FIRST_MS = 1000;

/** The user's notifications, with the number of unread ones. Give it a new `key` when the user changes. */
export function NotificationBell() {
  const navigate = useNavigate();
  const [data, setData] = useState<{ notifications: Notification[]; unread: number }>({ notifications: [], unread: 0 });
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const loaded = await listNotifications();
      if (turn !== latest.current) return;
      setData(loaded);
      setError(null);
    } catch (err) {
      if (turn === latest.current) setError(errorMessage(err));
    }
  }, []);

  // From time to time, but not in a tab that nobody sees.
  useEffect(() => {
    const look = () => {
      if (!document.hidden) void load();
    };
    const first = setTimeout(look, FIRST_MS);
    const timer = setInterval(look, POLL_MS);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
      latest.current++;
    };
  }, [load]);
  // At once when the open board gets a comment.
  useEffect(() => commentNews.subscribe(() => void load()), [load]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  async function read(ids?: string[]) {
    try {
      await markRead(ids);
    } catch (err) {
      return setError(errorMessage(err));
    }
    await load();
  }

  function follow({ id, readAt, board, comment }: Notification) {
    setOpen(false);
    if (!readAt) void read([id]);
    void navigate(`/boards/${board.id}`, { state: { comment: comment?.id } });
  }

  const { notifications, unread } = data;
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
        title="Notifications"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          if (!open) void load();
        }}
        className="relative rounded-lg p-2 text-muted hover:bg-paper hover:text-navy"
      >
        <Bell size={18} aria-hidden />
        {unread > 0 && (
          <span aria-hidden className="absolute -top-0.5 -right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-red-700 px-1 text-[10px] font-semibold text-white">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {open && (
        <section
          aria-label="Notifications"
          className="absolute top-full right-0 z-30 mt-2 flex max-h-[70dvh] w-80 flex-col rounded-2xl border border-line bg-white shadow-xl max-sm:fixed max-sm:top-16 max-sm:right-2 max-sm:left-2 max-sm:w-auto"
        >
          <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
            <h2 className="text-sm font-semibold">Notifications</h2>
            {unread > 0 && (
              <button type="button" onClick={() => void read()} className="text-xs underline underline-offset-2">
                Mark all as read
              </button>
            )}
          </header>
          <div className="min-h-0 space-y-2 overflow-y-auto p-2">
            <ErrorNote>{error}</ErrorNote>
            {notifications.length === 0 && !error && <p className="p-2 text-sm text-muted">Nothing yet. You are told here when someone mentions you in a comment or replies to you.</p>}
            <ul>
              {notifications.map((notification) => (
                <li key={notification.id}>
                  <button
                    type="button"
                    onClick={() => follow(notification)}
                    className={`flex w-full items-start gap-2 rounded-lg p-2 text-left text-sm hover:bg-paper ${notification.readAt ? "text-muted" : ""}`}
                  >
                    {notification.comment && <Avatar {...notification.comment.author} />}
                    <span className="min-w-0 flex-1">
                      <span className="block break-words">
                        <strong className="font-semibold">{notification.comment?.author.name}</strong>{" "}
                        {notification.type === "REPLY" ? "replied in your conversation on" : "mentioned you on"}{" "}
                        <strong className="font-semibold">{notification.board.title}</strong>
                      </span>
                      <span className="line-clamp-2 break-words text-muted">{notification.comment?.body}</span>
                      <span className="block text-xs text-muted">{when(notification.createdAt)}</span>
                    </span>
                    {!notification.readAt && <span role="img" aria-label="Unread" className="mt-1.5 size-2 shrink-0 rounded-full bg-red-700" />}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
    </div>
  );
}
