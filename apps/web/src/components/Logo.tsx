/** The mark is a sticky note with a folded corner, the same as in favicon.svg. */
export function Logo() {
  return (
    <span className="flex items-center gap-2.5 text-lg font-bold tracking-tight">
      <svg viewBox="0 0 32 32" className="size-8" aria-hidden>
        <path d="M6 1h20a5 5 0 0 1 5 5v15L21 31H6a5 5 0 0 1-5-5V6a5 5 0 0 1 5-5z" className="fill-brand" />
        <path d="M31 21h-6a4 4 0 0 0-4 4v6z" className="fill-sun" />
        <path d="M8 21V9l7 7 7-7v8" fill="none" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="stroke-white" />
      </svg>
      Mirro Studio
    </span>
  );
}
