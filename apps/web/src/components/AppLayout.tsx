import { LogOut } from "lucide-react";
import { useEffect } from "react";
import { Link, Navigate, Outlet, useLocation } from "react-router";
import { hasUnsavedEdits } from "../canvas/openBoards.ts";
import { api } from "../lib/api.ts";
import { expiryOf, useSession } from "../lib/session.ts";
import { Logo } from "./Logo.tsx";
import { NotificationBell } from "./NotificationBell.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { Avatar, Button, ErrorNote, Loading } from "./ui.tsx";

/** Wraps every signed-in page; `full` gives the page the whole window below the header, and doesn't wait for `user`. The server still checks each request; this only decides what to show. */
export function AppLayout({ full = false }: { full?: boolean }) {
  const { token, user, loadError, loadUser, left, leave } = useSession();
  const location = useLocation();

  useEffect(() => {
    if (token && !user) void loadUser();
  }, [token, user, loadUser]);

  // An open page shouldn't look signed in for longer than it is. This only asks the server, whose answer
  // signs out if the time is up: this computer's clock may be wrong.
  useEffect(() => {
    if (!token) return;
    const check = () => {
      // Those edits would be lost. The board says itself that the sign-in has ended.
      if (Date.now() >= expiryOf(token) && !hasUnsavedEdits()) api("/me").catch(() => {});
    };
    check();
    const timer = setInterval(check, 30_000);
    // Timers stand still while a computer sleeps.
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [token]);

  if (!token) return <Navigate to="/login" replace state={left ? undefined : { from: location.pathname }} />;
  if (loadError) {
    return (
      <div className="mx-auto max-w-md space-y-4 px-6 py-20">
        <ErrorNote>{loadError}</ErrorNote>
        <Button onClick={() => void loadUser()}>Try again</Button>
      </div>
    );
  }
  if (!user && !full) return <Loading />;

  return (
    <div className={`flex flex-col ${full ? "h-dvh" : "min-h-screen"}`}>
      <header className="flex font-brand items-center justify-between gap-4 border-b border-line bg-white px-6 py-3">
        <Link to="/">
          <Logo />
        </Link>
        {/* As high as with the user in it, so that the page doesn't move when they appear. */}
        <div className="flex min-h-10 items-center gap-2">
          <NotificationBell key={token} />
          {user && (
            <Link to="/settings" className="flex items-center gap-2 rounded-lg px-2 py-1 text-sm hover:bg-paper">
              <Avatar name={user.name} color={user.color} />
              <span className="hidden sm:inline">{user.name}</span>
            </Link>
          )}
          <button
            type="button"
            onClick={() => {
              if (!hasUnsavedEdits() || confirm("Some of your latest changes aren't saved yet and may be lost. Sign out anyway?")) leave();
            }}
            aria-label="Sign out"
            title="Sign out"
            className="rounded-lg p-2 text-muted hover:bg-paper hover:text-navy"
          >
            <LogOut size={18} aria-hidden />
          </button>
        </div>
      </header>
      {full ? (
        <main className="min-h-0 flex-1">
          <Outlet />
        </main>
      ) : (
        <div className="flex flex-1 flex-col font-brand lg:flex-row">
          <Sidebar />
          <main className="min-w-0 flex-1 p-4 sm:p-6 lg:px-8">
            <div className="mx-auto max-w-[100rem]">
              <Outlet />
            </div>
          </main>
        </div>
      )}
    </div>
  );
}
