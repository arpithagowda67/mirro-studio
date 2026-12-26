import { Check, LockKeyhole, Pipette, UserRound } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Button, ErrorNote, Field } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import { useSession, type User } from "../lib/session.ts";
import { useSubmit } from "../lib/useSubmit.ts";

const card = "flex flex-col gap-5 rounded-2xl border border-line bg-white p-6 sm:p-7";
// New accounts get one of these from the server.
const COLORS = [
  ["#e11d48", "Red"],
  ["#ea580c", "Orange"],
  ["#ca8a04", "Yellow"],
  ["#16a34a", "Green"],
  ["#0891b2", "Teal"],
  ["#2563eb", "Blue"],
  ["#7c3aed", "Purple"],
  ["#c026d3", "Pink"],
] as const;

export function SettingsPage() {
  const user = useSession((state) => state.user)!;
  // Kept here, so that the picture at the top shows changes before they are saved.
  const [name, setName] = useState(user.name);
  const [color, setColor] = useState(user.color);
  return (
    <div className="space-y-6">
      <section className="board-ground relative flex min-h-44 items-center overflow-hidden rounded-2xl border border-brand/15 px-6 py-7 sm:px-9">
        <div className="relative z-10 min-w-0 md:max-w-[55%]">
          <h1 className="text-3xl font-extrabold tracking-tight sm:text-4xl">Your settings</h1>
          <p className="mt-2 text-navy/75">Choose how others see you on a board, and keep your account safe.</p>
        </div>
        <Preview name={name.trim() || user.name} color={color} />
      </section>
      <div className="grid gap-6 xl:grid-cols-2">
        <ProfileForm name={name} setName={setName} color={color} setColor={setColor} />
        {isDemo(user) ? <DemoNote /> : <PasswordForm />}
      </div>
    </div>
  );
}

/** This person's cursor beside a note, as others see it. */
function Preview({ name, color }: { name: string; color: string }) {
  return (
    <div aria-hidden className="absolute inset-y-0 right-10 hidden w-80 md:block">
      <div className="absolute top-7 left-4 grid size-28 -rotate-6 place-items-center bg-sun p-3 text-center font-hand text-lg leading-tight shadow-md">
        This is how others see you
      </div>
      <div className="absolute top-20 left-28 max-w-52">
        <svg width="26" height="30" viewBox="-2 -2 20 26">
          <path d="M0 0l6 21 5-8 9-4z" fill={color} stroke="white" strokeWidth={2} strokeLinejoin="round" />
        </svg>
        <span style={{ backgroundColor: color }} className="ml-5 block truncate rounded-lg px-3 py-1 text-sm font-semibold text-white shadow-md">
          {name}
        </span>
      </div>
    </div>
  );
}

/** Demo accounts have no password (see demo.ts on the server). */
const isDemo = ({ email }: User) => /^demo-.*@example\.test$/.test(email);

function DemoNote() {
  return (
    <section className={card}>
      <Heading icon={<LockKeyhole size={20} />} title="Demo account" text="It has no password and lasts for 24 hours." />
      <p className="text-sm text-muted">
        You can't get back into it after signing out. To keep your boards, sign out, choose “Create an account” and start there.
      </p>
    </section>
  );
}

interface ProfileFormProps {
  name: string;
  setName(name: string): void;
  color: string;
  setColor(color: string): void;
}

function ProfileForm({ name, setName, color, setColor }: ProfileFormProps) {
  const user = useSession((state) => state.user)!;
  const setUser = useSession((state) => state.setUser);
  const [saved, setSaved] = useState(false);
  const { busy, error, submit } = useSubmit();
  const isCustom = !COLORS.some(([value]) => value === color.toLowerCase());

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSaved(false);
    void submit(async () => {
      const result = await api<{ user: User }>("/me", "PATCH", { name, color });
      setUser(result.user);
      setSaved(true);
    });
  }
  return (
    <form onSubmit={onSubmit} className={card}>
      <Heading icon={<UserRound size={20} />} title="Profile" text="Your name and colour appear on your cursor and comments." />
      <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
      <Field label="Email" value={user.email} disabled hint="Your email can't be changed" />
      <fieldset>
        <legend className="mb-2 text-sm font-medium">Colour</legend>
        <div className="flex flex-wrap gap-3">
          {COLORS.map(([value, label]) => (
            <label key={value} title={label} style={{ backgroundColor: value }} className={`${swatch} text-white`}>
              <input
                type="radio"
                name="color"
                aria-label={label}
                checked={value === color.toLowerCase()}
                onChange={() => setColor(value)}
                className="sr-only"
              />
              {value === color.toLowerCase() && <Check size={18} strokeWidth={3} aria-hidden />}
            </label>
          ))}
          <label
            title="Your own colour"
            style={isCustom ? { backgroundColor: color } : undefined}
            className={`${swatch} ${isCustom ? "text-white" : "border border-dashed border-navy/40 bg-white text-navy"}`}
          >
            <input
              type="color"
              aria-label="Your own colour"
              value={color}
              onChange={(e) => setColor(e.target.value)}
              className="absolute inset-0 size-full cursor-pointer opacity-0"
            />
            {isCustom ? <Check size={18} strokeWidth={3} aria-hidden /> : <Pipette size={17} aria-hidden />}
          </label>
        </div>
      </fieldset>
      <ErrorNote>{error}</ErrorNote>
      <div className="mt-auto flex items-center gap-3 pt-1">
        <Button type="submit" busy={busy}>
          Save profile
        </Button>
        {saved && (
          <span role="status" className="text-sm text-emerald-700">
            Profile saved
          </span>
        )}
      </div>
    </form>
  );
}

const swatch =
  "relative grid size-10 cursor-pointer place-items-center rounded-full transition-transform hover:scale-110 has-checked:ring-2 has-checked:ring-navy has-checked:ring-offset-2 has-focus-visible:outline-2 has-focus-visible:outline-offset-4 has-focus-visible:outline-brand motion-reduce:transition-none";

function Heading({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <div className="flex items-center gap-4">
      <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-pale text-brand">
        {icon}
      </span>
      <div>
        <h2 className="text-lg font-bold tracking-tight">{title}</h2>
        <p className="text-sm text-muted">{text}</p>
      </div>
    </div>
  );
}

function PasswordForm() {
  const changePassword = useSession((state) => state.changePassword);
  const [currentPassword, setCurrent] = useState("");
  const [newPassword, setNew] = useState("");
  const [saved, setSaved] = useState(false);
  const { busy, error, submit } = useSubmit();

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSaved(false);
    void submit(async () => {
      await changePassword(currentPassword, newPassword);
      setCurrent("");
      setNew("");
      setSaved(true);
    });
  }
  return (
    <form onSubmit={onSubmit} className={card}>
      <Heading icon={<LockKeyhole size={20} />} title="Password" text="Use one that you don't use anywhere else." />
      <Field
        label="Current password"
        type="password"
        autoComplete="current-password"
        value={currentPassword}
        onChange={(e) => setCurrent(e.target.value)}
        required
      />
      <Field
        label="New password"
        type="password"
        autoComplete="new-password"
        minLength={8}
        hint="At least 8 characters. Your other devices will be signed out."
        value={newPassword}
        onChange={(e) => setNew(e.target.value)}
        required
      />
      <ErrorNote>{error}</ErrorNote>
      <div className="mt-auto flex items-center gap-3 pt-1">
        <Button type="submit" busy={busy}>
          Change password
        </Button>
        {saved && (
          <span role="status" className="text-sm text-emerald-700">
            Password changed
          </span>
        )}
      </div>
    </form>
  );
}
