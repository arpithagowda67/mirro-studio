import type * as Y from "yjs";

/** Replace the characters from `start` to `end` with `insert`. */
interface Splice {
  start: number;
  end: number;
  insert: string;
}

// An emoji is stored as two halves. Cutting between them would damage it.
const splitsPair = (text: string, at: number) =>
  at > 0 && at < text.length && /[\uD800-\uDBFF]/.test(text[at - 1]!) && /[\uDC00-\uDFFF]/.test(text[at]!);

/** The smallest single replacement that turns `before` into `after`. */
export function diffText(before: string, after: string): Splice {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start++;
  while (splitsPair(before, start) || splitsPair(after, start)) start--;
  let tail = 0;
  while (tail < shorter - start && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  while (splitsPair(before, before.length - tail) || splitsPair(after, after.length - tail)) tail--;
  return { start, end: before.length - tail, insert: after.slice(start, after.length - tail) };
}

/**
 * Applies a person's edit, `before` -> `after`, to shared text that may have changed meanwhile.
 * Only characters they removed themselves are deleted; anything others typed since `before` stays.
 */
export function editText(shared: Y.Text, before: string, after: string): void {
  const mine = diffText(before, after);
  const theirs = diffText(before, shared.toString());
  const shift = theirs.insert.length - (theirs.end - theirs.start);

  // What I deleted, minus what they already replaced. Work from the end, so positions stay valid.
  const right = { start: Math.max(mine.start, theirs.end), end: mine.end };
  if (right.end > right.start) shared.delete(right.start + shift, right.end - right.start);
  const left = { start: mine.start, end: Math.min(mine.end, theirs.start) };
  if (left.end > left.start) shared.delete(left.start, left.end - left.start);

  if (!mine.insert) return;
  if (mine.start <= theirs.start) shared.insert(mine.start, mine.insert);
  // At or after their change: go behind it. Inside the part they replaced: right behind their text.
  else shared.insert(Math.max(mine.start, theirs.end) + shift, mine.insert);
}
