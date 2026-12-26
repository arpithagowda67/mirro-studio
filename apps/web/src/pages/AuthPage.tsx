import { ArrowRight } from "lucide-react";
import { useState, type FormEvent, type PointerEvent } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { Logo } from "../components/Logo.tsx";
import { MarkerArt, Playground } from "../components/Playground.tsx";
import { Button, ErrorNote, Field } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import { useSession, type User } from "../lib/session.ts";
import { useSubmit } from "../lib/useSubmit.ts";

export function AuthPage({ mode }: { mode: "login" | "register" }) {
  const isRegister = mode === "register";
  const { token, signIn, expired } = useSession();
  const location = useLocation();
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const { busy, error, submit } = useSubmit();

  // Return to the page that asked for a sign-in, such as a share link.
  const from = (location.state as { from?: string } | null)?.from ?? "/";
  const demo = useSubmit();
  const [demoBoard, setDemoBoard] = useState<{ boardId: string; commentId: string } | null>(null);
  if (token && demoBoard) return <Navigate to={`/boards/${demoBoard.boardId}`} state={{ comment: demoBoard.commentId }} replace />;
  if (token) return <Navigate to={from} replace />;

  function startDemo() {
    void demo.submit(async () => {
      const result = await api<{ token: string; user: User; boardId: string; commentId: string }>("/auth/demo", "POST");
      // Someone who came with a share link wants that board. Others get the sample board.
      if (!from.startsWith("/share/")) setDemoBoard(result);
      signIn(result.token, result.user);
    });
  }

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
    <main onPointerMove={lean} className="relative flex min-h-dvh flex-col overflow-hidden board-ground font-brand text-navy">
      <MarkerArt />
      <div className="relative z-20 p-5 sm:px-8 sm:py-6">
        <Logo />
      </div>
      <div className="pointer-events-none relative z-10 mx-auto flex w-full max-w-3xl flex-1 flex-col items-center px-5 pb-6 lg:justify-center lg:pb-28">
        <p className="text-center text-[clamp(2.5rem,5.2vw,4.5rem)] leading-none font-extrabold tracking-tight text-balance">
          Big ideas start{" "}
          <span className="relative inline-block">
            messy
            <svg viewBox="0 0 200 20" preserveAspectRatio="none" className="absolute -bottom-3 left-0 h-4 w-full" aria-hidden>
              <path pathLength={1} d="M4 12C40 2 60 18 100 9s60 6 96-1" fill="none" strokeWidth={7} strokeLinecap="round" className="play-draw stroke-sun [animation-delay:1s]" />
            </svg>
          </span>
        </p>
        <p className="mt-6 max-w-xl text-center text-lg text-balance text-navy/75">Bring your team to one live board, and let the AI help you sort it all out.</p>
        <div className="play-card pointer-events-auto mt-7 w-full max-w-sm rounded-3xl bg-white p-7">
          <h1 className="text-2xl font-bold tracking-tight">{isRegister ? "Create your account" : "Sign in"}</h1>
        {expired && <p role="status" className="mt-3 rounded-lg bg-brand-pale px-3 py-2 text-sm">Your session has ended. Please sign in again.</p>}
        <form onSubmit={onSubmit} className="mt-5 space-y-4">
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
          <Button type="submit" busy={busy} disabled={demo.busy} className="w-full">
            {isRegister ? "Create account" : "Sign in"}
          </Button>
        </form>
        <div className="mt-4 space-y-2">
          <Button variant="secondary" busy={demo.busy} disabled={busy} onClick={startDemo} className="w-full border-sun! bg-sun/40! font-semibold hover:bg-sun!">
            Try the demo {!demo.busy && <ArrowRight size={16} aria-hidden />}
          </Button>
          <p className="text-center text-xs text-muted">No account needed. The sample board is yours for a day.</p>
          <ErrorNote>{demo.error}</ErrorNote>
        </div>
        <p className="mt-5 text-sm text-muted">
          {isRegister ? "Already have an account? " : "New to Mirro? "}
          <Link
            to={isRegister ? "/login" : "/register"}
            state={location.state}
            className="font-semibold text-brand underline underline-offset-4"
          >
            {isRegister ? "Sign in" : "Create an account"}
          </Link>
        </p>
        </div>
      </div>
      <Playground />
    </main>
  );
}

/** The drawings follow a mouse a little, near ones more than far ones, which gives the page depth. */
function lean({ currentTarget, pointerType, clientX, clientY }: PointerEvent<HTMLElement>) {
  if (pointerType !== "mouse") return;
  currentTarget.style.setProperty("--lean-x", String(clientX / innerWidth - 0.5));
  currentTarget.style.setProperty("--lean-y", String(clientY / innerHeight - 0.5));
}
