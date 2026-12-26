import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { roleLabel, type Role } from "../lib/roles.ts";
import { useLoad } from "../lib/useLoad.ts";
import { useRefresh } from "../lib/useRefresh.ts";
import { BoardCover } from "./BoardCover.tsx";
import { ErrorNote, inputClass, Loading } from "./ui.tsx";

export interface Board {
  id: string;
  title: string;
  role: Role;
  updatedAt: string;
  workspace: { id: string; name: string };
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Every row of cards has the same columns, so that they line up. */
export const gridClass = "grid gap-5 sm:grid-cols-2 xl:grid-cols-4";

const EmptyNotes = () => (
  <svg viewBox="0 0 150 80" className="w-40" aria-hidden>
    <path d="M8 18l52-8 7 50-52 8z" className="fill-rose" />
    <path d="M86 8l52 8-7 50-52-8z" className="fill-mint" />
    <path d="M48 14h54v44L90 72H48z" className="fill-sun" />
    <path d="M102 58H90v14z" className="fill-black/20" />
    <path d="M75 30v24M63 42h24" strokeWidth={5} strokeLinecap="round" className="stroke-navy" />
  </svg>
);

/** Searchable boards, for one workspace or for everything the user can open. */
export function BoardList({ title, workspaceId, emptyText }: { title: string; workspaceId?: string; emptyText: string }) {
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  // Wait for a pause in typing instead of searching on every key.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim()), 250);
    return () => clearTimeout(timer);
  }, [input]);

  const params = new URLSearchParams({ q: query, ...(workspaceId && { workspaceId }) });
  const { lastData: data, error, reload } = useLoad<{ boards: Board[] }>(`/boards?${params}`);
  useRefresh(reload);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold tracking-tight">{title}</h2>
        <div className="relative w-full sm:max-w-xs">
          <Search size={16} aria-hidden className="absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
          <input
            type="search"
            aria-label="Search boards"
            placeholder="Search boards"
            maxLength={120}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            className={`${inputClass} pl-9`}
          />
        </div>
      </div>
      <ErrorNote>{error}</ErrorNote>
      {!data && !error && <Loading />}
      {data?.boards.length === 0 && (
        <div className="flex flex-col items-center gap-4 rounded-2xl border-2 border-dashed border-line bg-white px-6 py-10 text-center">
          {!query && <EmptyNotes />}
          <p className="text-muted">{query ? `No boards match "${query}".` : emptyText}</p>
        </div>
      )}
      <ul className={gridClass}>
        {data?.boards.map((board) => (
          <li key={board.id}>
            <Link
              to={`/boards/${board.id}`}
              className="group block overflow-hidden rounded-2xl border border-line bg-white transition hover:-translate-y-0.5 hover:border-brand hover:shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              <BoardCover id={board.id} />
              <span className="block p-4">
                <span className="block truncate font-semibold group-hover:text-brand">{board.title}</span>
                <span className="mt-1 block truncate text-sm text-muted">
                  {workspaceId ? "" : `${board.workspace.name} · `}
                  {roleLabel[board.role]}
                </span>
                <span className="mt-2 block text-xs text-muted">Updated {dateFormat.format(new Date(board.updatedAt))}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
