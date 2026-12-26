import { Sparkles, Shuffle } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";

/** Text and look of a note, where it lies at first (x, y in percent, angle), and its group and place in it. */
const NOTES: [text: string, look: string, x: number, y: number, angle: number, group: 0 | 1, place: number][] = [
  ["Login takes too long", "from-[#ffe272] to-[#ffcf33]", 11, 33, -8, 0, 0],
  ["Show who is online", "from-[#ffc4dc] to-[#ff9fc4]", 24.5, 50, 6, 1, 0],
  ["Speak my ideas", "from-[#ffc4dc] to-[#ff9fc4]", 9.5, 72, -5, 1, 1],
  ["Forgot my password again!", "from-[#ffe272] to-[#ffcf33]", 81, 27, 7, 0, 1],
  ["Draw it as a diagram", "from-[#ffc4dc] to-[#ff9fc4]", 91, 55, -6, 1, 2],
  ["Too many steps", "from-[#ffe272] to-[#ffcf33]", 76.5, 74, 5, 0, 2],
];
const GROUPS = [{ x: 15.5, title: "Sign-up problems" }, { x: 84.5, title: "Ideas to build" }];

const vars = (values: Record<string, string | number>) => values as CSSProperties;

/**
 * The sign-in page is a small whiteboard itself. Notes can be dragged, and a button sorts them, as the
 * AI does on a real board. Here nothing is sent anywhere: the notes and their groups are fixed.
 */
export function Playground() {
  const [grouped, setGrouped] = useState(false);
  const [moved, setMoved] = useState<Record<number, { x: number; y: number }>>({});
  const [dragged, setDragged] = useState<number | null>(null);
  const grab = useRef({ x: 0, y: 0 });
  const touched = useRef(false);

  // Shows once by itself what happens, unless someone is already playing.
  useEffect(() => {
    const timer = setTimeout(() => !touched.current && setGrouped(true), 4500);
    return () => clearTimeout(timer);
  }, []);

  function toggle() {
    touched.current = true;
    setMoved({});
    setGrouped(!grouped);
  }
  const noteEvents = (i: number) => ({
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      touched.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      const { x, y } = moved[i] ?? { x: 0, y: 0 };
      grab.current = { x: event.clientX - x, y: event.clientY - y };
      setDragged(i);
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      if (dragged === i) setMoved({ ...moved, [i]: { x: event.clientX - grab.current.x, y: event.clientY - grab.current.y } });
    },
    onPointerUp: () => setDragged(null),
    onPointerCancel: () => setDragged(null),
  });

  return (
    <div className="play relative h-[25rem] overflow-hidden lg:absolute lg:inset-0 lg:h-auto">
      <div aria-hidden>
        {GROUPS.map(({ x, title }) => (
          <div key={title} className={`play-frame ${grouped ? "opacity-100" : "scale-95 opacity-0"}`} style={vars({ "--x": x })}>
            <span>{title}</span>
          </div>
        ))}
        {NOTES.map(([text, look, x, y, angle, group, place], i) => (
          <div
            key={text}
            {...noteEvents(i)}
            className={`play-note font-hand bg-linear-to-br ${look} ${dragged === i ? "is-dragged" : ""}`}
            style={vars({
              "--x": grouped ? GROUPS[group]!.x : x,
              "--y": grouped ? 34 + place * 18.5 : y,
              "--r": `${grouped ? 0 : angle}deg`,
              "--i": i,
              translate: `${moved[i]?.x ?? 0}px ${moved[i]?.y ?? 0}px`,
            })}
          >
            {text}
          </div>
        ))}
        <Cursor name="Asha" className="play-asha" look="fill-brand bg-brand" />
        <Cursor name="Ravi" className="play-ravi" look="fill-[#d9480f] bg-[#d9480f]" />
      </div>
      <button
        type="button"
        onClick={toggle}
        className="absolute bottom-5 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full bg-sun px-5 py-3 font-semibold whitespace-nowrap text-navy shadow-[0_6px_0_#e0b41f] transition hover:-translate-y-0.5 hover:bg-[#ffe27a] focus-visible:outline-3 focus-visible:outline-offset-3 focus-visible:outline-brand active:translate-y-1 active:shadow-none lg:bottom-7"
      >
        {grouped ? <Shuffle size={18} aria-hidden /> : <Sparkles size={18} aria-hidden />}
        {grouped ? "Mix the notes up" : "Sort the notes"}
      </button>
    </div>
  );
}

function Cursor({ name, className, look }: { name: string; className: string; look: string }) {
  const [fill, ground] = look.split(" ");
  return (
    <div className={`pointer-events-none absolute z-20 ${className}`}>
      <svg viewBox="0 0 24 28" className={`size-7 stroke-white ${fill}`} strokeWidth={2} strokeLinejoin="round">
        <path d="M2 2l7 23 5-9 9-4z" />
      </svg>
      <span className={`ml-5 rounded-lg px-2.5 py-1 text-sm font-bold text-white ${ground}`}>{name}</span>
    </div>
  );
}

/** Broad marker strokes and small sketches that draw themselves behind everything. */
export function MarkerArt() {
  return (
    <svg viewBox="0 0 1440 810" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 size-full" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <g className="play-far">
        <path pathLength={1} className="play-draw stroke-[#ffdccf]" strokeWidth={92} d="M-80 640C120 470 210 860 400 700S560 560 640 900" />
        <path pathLength={1} className="play-draw stroke-[#cdf3e2] [animation-delay:.35s]" strokeWidth={92} d="M860-70C930 150 1090-30 1180 120S1330 250 1520 60" />
        <path pathLength={1} className="play-draw stroke-[#dde4ff] [animation-delay:.15s]" strokeWidth={150} d="M-60 130C260-40 420 330 760 210S1190 420 1520 560" />
      </g>
      <g className="play-near stroke-brand/55" strokeWidth={4}>
        {/* A light bulb */}
        <g transform="translate(1014 372) rotate(10) scale(.8) translate(-380 -118)">
          <path pathLength={1} className="play-draw [animation-delay:.9s]" d="M352 168c-26-18-34-52-14-78s60-28 80-4 12 60-12 80c-6 6-8 14-8 22h-36c0-8-4-16-10-20z" />
          <path pathLength={1} className="play-draw [animation-delay:1.3s]" d="M364 202h32M369 215h22M380 188v-46M368 128l12 14 12-14M380 40V22M306 70l-15-10M454 70l15-10M296 124h-18M464 124h18" />
        </g>
        {/* A small diagram */}
        <path pathLength={1} transform="translate(-478 -118) scale(.85)" className="play-draw [animation-delay:1.1s]" d="M960 640h76v48h-76zM1036 664h52M1078 654l12 10-12 10M1134 628l38 36-38 36-38-36zM1134 700v40M1124 730l10 12 10-12" />
      </g>
    </svg>
  );
}
