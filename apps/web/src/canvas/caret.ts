import { diffText } from "@mirro/board";

/** Where a caret at `position` belongs after someone else changed the text around it. */
export function moveCaret(before: string, after: string, position: number): number {
  const { start, end, insert } = diffText(before, after);
  if (position <= start) return position;
  return position < end ? start + insert.length : position + after.length - before.length;
}
