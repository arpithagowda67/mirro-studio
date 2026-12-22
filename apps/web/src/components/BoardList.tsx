import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { roleLabel, type Role } from "../lib/roles.ts";
import { useLoad } from "../lib/useLoad.ts";
import { ErrorNote, inputClass, Loading } from "./ui.tsx";

export interface Board {
  id: string;
  title: string;
  role: Role;
  updatedAt: string;
  workspace: { id: string; name: string };
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Searchable boards, for one workspace or for everything the user can open. */
export function BoardList({ workspaceId, emptyText }: { workspaceId?: string; emptyText: string }) {
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  // Wait for a pause in typing instead of searching on every key.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim()), 250);
    return () => clearTimeout(timer);
  }, [input]);

  const params = new URLSearchParams({ q: query, ...(workspaceId && { workspaceId }) });
  const { data, error } = useLoad<{ boards: Board[] }>(`/boards?${params}`);

  return (
    <div className="space-y-4">
      <div className="relative max-w-sm">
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
      <ErrorNote>{error}</ErrorNote>
      {!data && !error && <Loading />}
      {data?.boards.length === 0 && (
        <p className="py-6 text-sm text-muted">{query ? `No boards match "${query}".` : emptyText}</p>
      )}
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {data?.boards.map((board) => (
          <li key={board.id}>
            <Link
              to={`/boards/${board.id}`}
              className="block rounded-2xl border border-line bg-white p-5 transition-colors hover:border-navy/40"
            >
              <span className="block truncate font-medium">{board.title}</span>
              <span className="mt-1 block truncate text-sm text-muted">
                {workspaceId ? "" : `${board.workspace.name} · `}
                {roleLabel[board.role]}
              </span>
              <span className="mt-3 block text-xs text-muted">Updated {dateFormat.format(new Date(board.updatedAt))}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
