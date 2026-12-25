import { LogOut, PenTool } from "lucide-react";
import { useEffect } from "react";
import { Link, Navigate, Outlet, useLocation } from "react-router";
import { hasUnsavedEdits } from "../canvas/openBoards.ts";
import { useSession } from "../lib/session.ts";
import { NotificationBell } from "./NotificationBell.tsx";
import { Avatar, Button, ErrorNote, Loading } from "./ui.tsx";

/** Wraps every signed-in page; `full` gives the page the whole window below the header, and doesn't wait for `user`. The server still checks each request; this only decides what to show. */
export function AppLayout({ full = false }: { full?: boolean }) {
  const { token, user, loadError, loadUser, signOut } = useSession();
  const location = useLocation();

  useEffect(() => {
    if (token && !user) void loadUser();
  }, [token, user, loadUser]);

  if (!token) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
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
      <header className="flex items-center justify-between gap-4 border-b border-line bg-white px-6 py-3">
        <Link to="/" className="flex items-center gap-2 font-semibold">
          <PenTool size={20} aria-hidden /> Mirro Studio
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
              if (!hasUnsavedEdits() || confirm("Some of your latest changes aren't saved yet and may be lost. Sign out anyway?")) signOut();
            }}
            aria-label="Sign out"
            title="Sign out"
            className="rounded-lg p-2 text-muted hover:bg-paper hover:text-navy"
          >
            <LogOut size={18} aria-hidden />
          </button>
        </div>
      </header>
      <main className={full ? "min-h-0 flex-1" : "mx-auto w-full max-w-6xl flex-1 px-6 py-10"}>
        <Outlet />
      </main>
    </div>
  );
}
