import { UserPlus, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { ROLES, roleLabel, type Role } from "../lib/roles.ts";
import type { User } from "../lib/session.ts";
import { useSubmit } from "../lib/useSubmit.ts";
import { Avatar, Button, ErrorNote, inputClass } from "./ui.tsx";

export interface Person extends User {
  role: Role;
  /** Extra explanation, such as where the role comes from. */
  note?: string;
  locked?: boolean;
  removeLabel?: string;
}

interface PeopleEditorProps {
  people: Person[];
  canManage: boolean;
  onAdd(email: string, role: Role): Promise<void>;
  onChangeRole(person: Person, role: Role): Promise<void>;
  onRemove(person: Person): Promise<void>;
}

/** Lists people and their roles. Shared by the workspace page and the board share dialog. */
export function PeopleEditor({ people, canManage, onAdd, onChangeRole, onRemove }: PeopleEditorProps) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("EDITOR");
  const { busy, error, submit } = useSubmit();

  function add(event: FormEvent) {
    event.preventDefault();
    void submit(async () => {
      await onAdd(email, role);
      setEmail("");
    });
  }

  return (
    <div className="space-y-4">
      {canManage && (
        <form onSubmit={add} className="flex flex-wrap gap-2">
          <input
            type="email"
            required
            aria-label="Email to add"
            placeholder="name@company.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={`${inputClass} min-w-40 flex-1 basis-40`}
          />
          <RoleSelect label="Role for the new person" value={role} onChange={setRole} />
          <Button type="submit" busy={busy}>
            <UserPlus size={16} aria-hidden /> Add
          </Button>
        </form>
      )}
      <ErrorNote>{error}</ErrorNote>
      <ul className="divide-y divide-line">
        {people.map((person) => (
          <li key={person.id} className="flex items-center gap-3 py-3">
            <Avatar name={person.name} color={person.color} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{person.name}</p>
              <p className="truncate text-xs text-muted">
                {person.email}
                {person.note && ` · ${person.note}`}
              </p>
            </div>
            {canManage && !person.locked ? (
              <RoleSelect
                label={`Role for ${person.name}`}
                value={person.role}
                disabled={busy}
                onChange={(next) => void submit(() => onChangeRole(person, next))}
              />
            ) : (
              <span className="text-sm text-muted">{roleLabel[person.role]}</span>
            )}
            {canManage && person.removeLabel && (
              <button
                type="button"
                disabled={busy}
                aria-label={`${person.removeLabel} ${person.name}`}
                title={person.removeLabel}
                onClick={() => void submit(() => onRemove(person))}
                className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-red-700"
              >
                <X size={16} aria-hidden />
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

interface RoleSelectProps {
  label: string;
  value: Role;
  options?: Role[];
  disabled?: boolean;
  onChange(role: Role): void;
}

export function RoleSelect({ label, value, options = ROLES, disabled, onChange }: RoleSelectProps) {
  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as Role)}
      className="rounded-lg border border-line bg-white px-2 py-2 text-sm"
    >
      {options.map((role) => (
        <option key={role} value={role}>
          {roleLabel[role]}
        </option>
      ))}
    </select>
  );
}
