import { Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { BoardList, gridClass, type Board } from "../components/BoardList.tsx";
import { NameDialog } from "../components/NameDialog.tsx";
import { Button } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import { canEdit } from "../lib/roles.ts";
import { useSession } from "../lib/session.ts";
import { useWorkspaces, type Workspace } from "../lib/workspaces.ts";

export function HomePage() {
  const user = useSession((state) => state.user)!;
  const navigate = useNavigate();
  const { workspaces, load } = useWorkspaces();
  const [creating, setCreating] = useState(false);
  // New boards go into the first workspace where this person may make some. Without one, they get their own.
  const target = workspaces?.find((workspace) => canEdit(workspace.role));

  return (
    <div className="space-y-9">
      <section className="board-ground relative flex min-h-48 items-center overflow-hidden rounded-2xl border border-brand/15 px-6 py-7 sm:px-9">
        <div className="relative z-10 min-w-0 md:max-w-[55%]">
          <h1 className="text-3xl leading-tight font-extrabold tracking-tight wrap-break-word sm:text-4xl">Welcome, {user.name}</h1>
          <p className="mt-2 text-navy/75">Start a board, bring your team in, and let the AI help you sort the ideas.</p>
          <Button disabled={!workspaces} onClick={() => setCreating(true)} className="mt-5 min-h-11 px-5 text-base font-semibold">
            <Plus size={18} aria-hidden /> New board
          </Button>
        </div>
        <Banner />
      </section>
      <BoardList title="Recent boards" emptyText="No boards yet. Click “New board” to make your first one." />
      <section>
        <h2 className="mb-4 text-xl font-bold tracking-tight">What you can do on a board</h2>
        <ul className={gridClass}>
          {FEATURES.map(({ title, text, ground, picture }) => (
            <li key={title} className="overflow-hidden rounded-2xl border border-line bg-white">
              <svg viewBox="0 0 280 120" className={`block w-full ${ground}`} fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                {picture}
              </svg>
              <div className="p-4">
                <h3 className="font-semibold">{title}</h3>
                <p className="mt-1 text-sm text-muted">{text}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>
      {creating && (
        <NameDialog
          title="New board"
          label="Board title"
          action="Create board"
          maxLength={120}
          onClose={() => setCreating(false)}
          onSave={async (title) => {
            let id = target?.id;
            if (!id) {
              id = (await api<{ workspace: Workspace }>("/workspaces", "POST", { name: "My workspace" })).workspace.id;
              await load(); // So that trying again doesn't make another one.
            }
            const { board } = await api<{ board: Board }>(`/workspaces/${id}/boards`, "POST", { title });
            void navigate(`/boards/${board.id}`);
          }}
        />
      )}
    </div>
  );
}

const Note = ({ x, y, fill, size = 34 }: { x: number; y: number; fill: string; size?: number }) => (
  <g transform={`translate(${x} ${y}) scale(${size / 34})`}>
    <path d="M0 0h34v25l-9 9H0z" className={fill} />
    <path d="M34 25h-9v9z" className="fill-black/20" />
    <path d="M7 10h20M7 17h13" strokeWidth={2.5} className="stroke-navy/40" />
  </g>
);
const Pointer = ({ x, y, fill }: { x: number; y: number; fill: string }) => (
  <path d="M0 0l6 21 5-8 9-4z" transform={`translate(${x} ${y})`} strokeWidth={2} className={`stroke-white ${fill}`} />
);

const FEATURES: { title: string; text: string; ground: string; picture: ReactNode }[] = [
  {
    title: "Group notes with AI", text: "Select sticky notes, open AI, and it sorts them by topic.", ground: "bg-[#fff6d8]",
    picture: (
      <>
        <rect x={34} y={18} width={98} height={84} rx={10} strokeWidth={2} className="fill-white/70 stroke-navy/20" />
        <rect x={148} y={18} width={98} height={84} rx={10} strokeWidth={2} className="fill-white/70 stroke-navy/20" />
        <Note x={46} y={32} fill="fill-sun" /><Note x={86} y={32} fill="fill-sun" /><Note x={46} y={72} size={22} fill="fill-sun" />
        <Note x={160} y={32} fill="fill-rose" /><Note x={200} y={32} fill="fill-rose" /><Note x={160} y={72} size={22} fill="fill-rose" />
      </>
    ),
  },
  {
    title: "Describe a diagram", text: "Write what you need. The AI draws the boxes and arrows.", ground: "bg-[#e2f7ed]",
    picture: (
      <g strokeWidth={2.5} className="stroke-navy/70">
        <rect x={28} y={42} width={58} height={36} rx={8} className="fill-white" />
        <path d="M150 28l34 32-34 32-34-32z" className="fill-mint" />
        <rect x={206} y={18} width={48} height={32} rx={8} className="fill-white" />
        <rect x={206} y={70} width={48} height={32} rx={8} className="fill-white" />
        <path d="M86 60h24M104 54l6 6-6 6M176 52l14-18h10M194 28l6 6-6 6M176 68l14 18h10M194 80l6 6-6 6" />
      </g>
    ),
  },
  {
    title: "Speak your ideas", text: "Your words become sticky notes, on your device, in Chrome.", ground: "bg-[#ffeaf2]",
    picture: (
      <>
        <circle cx={62} cy={60} r={26} className="fill-brand" />
        <path d="M62 47v14M54 59c0 12 16 12 16 0M62 69v5" strokeWidth={3.5} className="stroke-white" />
        <path d="M104 54v12M116 44v32M128 34v52M140 48v24M152 40v40M164 54v12" strokeWidth={5} className="stroke-brand/60" />
        <Note x={186} y={30} size={60} fill="fill-rose" />
      </>
    ),
  },
  {
    title: "Work together live", text: "Share a board and see everyone's cursor as they edit.", ground: "bg-[#e8ecff]",
    picture: (
      <>
        <Note x={62} y={28} size={64} fill="fill-sun" /><Note x={156} y={28} size={64} fill="fill-mint" />
        <Pointer x={112} y={70} fill="fill-brand" /><Pointer x={210} y={62} fill="fill-[#d9480f]" />
      </>
    ),
  },
];

/** Loose notes on the left become a tidy group on the right. */
const Banner = () => (
  <svg viewBox="0 0 440 190" className="absolute right-6 bottom-0 hidden h-full md:block" fill="none" strokeLinecap="round" aria-hidden>
    <g transform="translate(22 28) rotate(-10)"><Note x={0} y={0} size={56} fill="fill-sun" /></g>
    <g transform="translate(96 74) rotate(9)"><Note x={0} y={0} size={56} fill="fill-rose" /></g>
    <g transform="translate(14 112) rotate(6)"><Note x={0} y={0} size={56} fill="fill-mint" /></g>
    <path d="M172 118c22-26 44-26 62-20M224 86l12 11-14 9" strokeWidth={3.5} className="stroke-brand" />
    <rect x={254} y={24} width={168} height={142} rx={14} strokeWidth={2} className="fill-white/80 stroke-brand/40" />
    <Note x={270} y={40} size={42} fill="fill-sun" /><Note x={317} y={40} size={42} fill="fill-sun" /><Note x={364} y={40} size={42} fill="fill-sun" />
    <Note x={270} y={102} size={42} fill="fill-rose" /><Note x={317} y={102} size={42} fill="fill-rose" /><Note x={364} y={102} size={42} fill="fill-mint" />
  </svg>
);
