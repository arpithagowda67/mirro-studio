import { Check, Copy, Link2, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "../lib/api.ts";
import { roleLabel, type Role } from "../lib/roles.ts";
import { useLoad } from "../lib/useLoad.ts";
import { useSubmit } from "../lib/useSubmit.ts";
import { PeopleEditor, RoleSelect, type Person } from "./PeopleEditor.tsx";
import { Button, Dialog, ErrorNote, inputClass, Loading } from "./ui.tsx";

interface BoardPerson extends Person {
  workspaceRole: Role | null;
  hasBoardRole: boolean;
}
interface ShareLink {
  id: string;
  token: string;
  role: Role;
}

function describe(person: BoardPerson): BoardPerson {
  if (person.workspaceRole === "OWNER") return { ...person, note: "Workspace owner", locked: true };
  if (!person.hasBoardRole) return { ...person, note: "From the workspace" };
  if (!person.workspaceRole) return { ...person, note: "Guest", removeLabel: "Remove" };
  return { ...person, note: "Set on this board", removeLabel: "Reset to workspace role for" };
}

export function ShareDialog({ boardId, onClose, onChanged }: { boardId: string; onClose(): void; onChanged(): void }) {
  const path = `/boards/${boardId}`;
  const { data, error, reload } = useLoad<{ members: BoardPerson[] }>(`${path}/members`);
  const refresh = () => {
    reload();
    // The change may have been to the user's own role.
    onChanged();
  };
  return (
    <Dialog title="Share this board" onClose={onClose}>
      <div className="space-y-8">
        <section>
          <h3 className="mb-3 text-sm font-semibold">People</h3>
          <ErrorNote>{error}</ErrorNote>
          {!data && !error && <Loading />}
          {data && (
            <PeopleEditor
              people={data.members.map(describe)}
              canManage
              onAdd={async (email, role) => {
                await api(`${path}/members`, "POST", { email, role });
                refresh();
              }}
              onChangeRole={async (person, role) => {
                await api(`${path}/members/${person.id}`, "PATCH", { role });
                refresh();
              }}
              onRemove={async (person) => {
                await api(`${path}/members/${person.id}`, "DELETE");
                refresh();
              }}
            />
          )}
        </section>
        <ShareLinks path={`${path}/share-links`} />
      </div>
    </Dialog>
  );
}

function ShareLinks({ path }: { path: string }) {
  const { data, error: loadError, reload } = useLoad<{ links: ShareLink[] }>(path);
  const [role, setRole] = useState<Role>("VIEWER");
  const [copied, setCopied] = useState<string | null>(null);
  const { busy, error, submit } = useSubmit();
  const urlOf = (link: ShareLink) => `${window.location.origin}/share/${link.token}`;

  return (
    <section>
      <h3 className="text-sm font-semibold">Share links</h3>
      <p className="mt-1 mb-3 text-xs text-muted">
        Anyone signed in with the link can join with its role. Turning a link off doesn't remove people who already
        joined.
      </p>
      <div className="flex gap-2">
        <RoleSelect
          label="Role for the link"
          value={role}
          options={["EDITOR", "COMMENTER", "VIEWER"]}
          onChange={setRole}
        />
        <Button
          variant="secondary"
          busy={busy}
          onClick={() =>
            void submit(async () => {
              await api(path, "POST", { role });
              reload();
            })
          }
        >
          <Link2 size={16} aria-hidden /> Create link
        </Button>
      </div>
      <div className="mt-3">
        <ErrorNote>{error ?? loadError}</ErrorNote>
      </div>
      <ul className="mt-3 space-y-2">
        {data?.links.map((link) => (
          <li key={link.id} className="flex items-center gap-2">
            <span className="w-24 shrink-0 text-sm">{roleLabel[link.role]}</span>
            {/* Selectable, so the link can still be copied by hand if the clipboard is blocked. */}
            <input
              readOnly
              aria-label={`${roleLabel[link.role]} link`}
              value={urlOf(link)}
              onFocus={(e) => e.target.select()}
              className={inputClass}
            />
            <button
              type="button"
              aria-label={`Copy ${roleLabel[link.role]} link`}
              title="Copy"
              className="rounded-lg p-2 text-muted hover:bg-paper hover:text-navy"
              onClick={() =>
                void navigator.clipboard?.writeText(urlOf(link)).then(
                  () => setCopied(link.id),
                  () => setCopied(null),
                )
              }
            >
              {copied === link.id ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
            </button>
            <button
              type="button"
              aria-label={`Turn off ${roleLabel[link.role]} link`}
              title="Turn off"
              disabled={busy}
              className="rounded-lg p-2 text-muted hover:bg-paper hover:text-red-700"
              onClick={() =>
                void submit(async () => {
                  await api(`${path}/${link.id}`, "DELETE");
                  reload();
                })
              }
            >
              <Trash2 size={16} aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
