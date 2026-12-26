const GROUNDS = ["bg-[#e4e9ff]", "bg-[#ffe9e1]", "bg-[#dff6eb]", "bg-[#fff4cf]", "bg-[#ffe9f2]"];
const NOTES = ["fill-sun", "fill-white", "fill-rose", "fill-mint", "fill-[#9fb0ff]"];

/** A colourful cover that always looks the same for the same board. It doesn't show what is on the board. */
export function BoardCover({ id }: { id: string }) {
  let seed = 7;
  for (const char of id) seed = (seed * 31 + char.charCodeAt(0)) >>> 0;
  const pick = (from: number, count: number) => (seed >>> from) % count;
  const ground = pick(0, GROUNDS.length);
  const notes = [0, 1, 2].map((i) => {
    const fill = NOTES[(pick(3, NOTES.length) + i) % NOTES.length]!;
    return { fill, x: 34 + i * 88 + pick(5 + i * 3, 16), y: 22 + pick(8 + i * 4, 30), angle: pick(6 + i * 4, 17) - 8 };
  });
  return (
    <svg viewBox="0 0 320 130" preserveAspectRatio="xMidYMid slice" className={`block h-32 w-full ${GROUNDS[ground]}`} aria-hidden>
      <path d={`M${notes[0]!.x + 32} ${notes[0]!.y + 30}Q${notes[1]!.x + 20} ${pick(4, 2) ? 6 : 126} ${notes[2]!.x + 32} ${notes[2]!.y + 30}`} fill="none" strokeWidth={3} strokeDasharray="1 9" strokeLinecap="round" className="stroke-navy/35" />
      {notes.map(({ fill, x, y, angle }, i) => (
        <g key={i} transform={`translate(${x} ${y}) rotate(${angle} 32 30)`}>
          <path d="M3 4h64v60H3z" className="fill-navy/10" />
          <path d="M0 0h64v48L52 60H0z" className={fill} />
          <path d="M64 48H52v12z" className="fill-black/20" />
          <path d="M11 17h40M11 28h30" strokeWidth={4} strokeLinecap="round" className="stroke-navy/35" />
        </g>
      ))}
    </svg>
  );
}
