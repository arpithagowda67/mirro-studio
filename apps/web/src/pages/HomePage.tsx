import { CircleAlert, CircleCheck, LoaderCircle, PenTool } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../lib/api.ts";

type Status = "checking" | "online" | "offline";

const statusView = {
  checking: { icon: LoaderCircle, text: "Connecting to the server", className: "text-muted" },
  online: { icon: CircleCheck, text: "Server and database are connected", className: "text-emerald-700" },
  offline: { icon: CircleAlert, text: "The server can't be reached", className: "text-red-700" },
};

export function HomePage() {
  const [status, setStatus] = useState<Status>("checking");

  useEffect(() => {
    const controller = new AbortController();
    api("/health", { signal: controller.signal })
      .then(() => setStatus("online"))
      .catch(() => {
        if (!controller.signal.aborted) setStatus("offline");
      });
    return () => controller.abort();
  }, []);

  const { icon: Icon, text, className } = statusView[status];
  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-line bg-white px-6 py-4">
        <span className="flex items-center gap-2 font-semibold">
          <PenTool size={20} aria-hidden /> Mirro Studio
        </span>
      </header>
      <main className="mx-auto w-full max-w-3xl flex-1 px-6 py-20">
        <h1 className="text-4xl font-semibold tracking-tight">Think together on one canvas</h1>
        <p className="mt-4 text-lg text-muted">
          A shared whiteboard for retros, brainstorms and system design.
        </p>
        <p role="status" className={`mt-10 flex items-center gap-2 text-sm ${className}`}>
          <Icon size={18} aria-hidden /> {text}
        </p>
      </main>
    </div>
  );
}
