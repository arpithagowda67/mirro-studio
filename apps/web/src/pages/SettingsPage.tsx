import { useState, type FormEvent } from "react";
import { Button, ErrorNote, Field } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import { useSession, type User } from "../lib/session.ts";
import { useSubmit } from "../lib/useSubmit.ts";

const card = "rounded-2xl border border-line bg-white p-6 space-y-4";

export function SettingsPage() {
  return (
    <div className="mx-auto max-w-lg space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">Your settings</h1>
      <ProfileForm />
      <PasswordForm />
    </div>
  );
}

function ProfileForm() {
  const user = useSession((state) => state.user)!;
  const setUser = useSession((state) => state.setUser);
  const [name, setName] = useState(user.name);
  const [color, setColor] = useState(user.color);
  const [saved, setSaved] = useState(false);
  const { busy, error, submit } = useSubmit();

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
      <h2 className="font-semibold">Profile</h2>
      <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
      <Field label="Email" value={user.email} disabled hint="Your email can't be changed" />
      <Field label="Colour" type="color" value={color} onChange={(e) => setColor(e.target.value)} />
      <ErrorNote>{error}</ErrorNote>
      <div className="flex items-center gap-3">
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

function PasswordForm() {
  const replaceToken = useSession((state) => state.replaceToken);
  const [currentPassword, setCurrent] = useState("");
  const [newPassword, setNew] = useState("");
  const [saved, setSaved] = useState(false);
  const { busy, error, submit } = useSubmit();

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSaved(false);
    void submit(async () => {
      const { token } = await api<{ token: string }>("/me/password", "POST", { currentPassword, newPassword });
      replaceToken(token);
      setCurrent("");
      setNew("");
      setSaved(true);
    });
  }
  return (
    <form onSubmit={onSubmit} className={card}>
      <h2 className="font-semibold">Password</h2>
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
      <div className="flex items-center gap-3">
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
