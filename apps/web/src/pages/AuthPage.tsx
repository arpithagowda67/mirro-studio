import { PenTool } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { Button, ErrorNote, Field } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import { useSession, type User } from "../lib/session.ts";
import { useSubmit } from "../lib/useSubmit.ts";

export function AuthPage({ mode }: { mode: "login" | "register" }) {
  const isRegister = mode === "register";
  const { token, signIn } = useSession();
  const location = useLocation();
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const { busy, error, submit } = useSubmit();

  // Return to the page that asked for a sign-in, such as a share link.
  const from = (location.state as { from?: string } | null)?.from ?? "/";
  if (token) return <Navigate to={from} replace />;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void submit(async () => {
      const { name, email, password } = form;
      const body = isRegister ? { name, email, password } : { email, password };
      const result = await api<{ token: string; user: User }>(`/auth/${mode}`, "POST", body);
      signIn(result.token, result.user);
    });
  }
  const field = (key: keyof typeof form) => ({
    value: form[key],
    onChange: (event: { target: HTMLInputElement }) => setForm({ ...form, [key]: event.target.value }),
    required: true,
  });

  return (
    <main className="flex min-h-screen items-center justify-center px-6 py-12">
      <div className="w-full max-w-sm">
        <p className="mb-8 flex items-center gap-2 font-semibold">
          <PenTool size={22} aria-hidden /> Mirro Studio
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">
          {isRegister ? "Create your account" : "Sign in"}
        </h1>
        <form onSubmit={onSubmit} className="mt-6 space-y-4">
          {isRegister && <Field label="Name" autoComplete="name" maxLength={80} {...field("name")} />}
          <Field label="Email" type="email" autoComplete="email" {...field("email")} />
          <Field
            label="Password"
            type="password"
            autoComplete={isRegister ? "new-password" : "current-password"}
            minLength={isRegister ? 8 : undefined}
            hint={isRegister ? "At least 8 characters" : undefined}
            {...field("password")}
          />
          <ErrorNote>{error}</ErrorNote>
          <Button type="submit" busy={busy} className="w-full">
            {isRegister ? "Create account" : "Sign in"}
          </Button>
        </form>
        <p className="mt-6 text-sm text-muted">
          {isRegister ? "Already have an account? " : "New to Mirro? "}
          <Link
            to={isRegister ? "/login" : "/register"}
            state={location.state}
            className="font-medium text-navy underline underline-offset-4"
          >
            {isRegister ? "Sign in" : "Create an account"}
          </Link>
        </p>
      </div>
    </main>
  );
}
