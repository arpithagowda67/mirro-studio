import { expect, it } from "vitest";
import { moveCaret } from "../src/canvas/caret.ts";

// The bar is the caret.
it.each([
  ["hello|", "hello world", "hello| world"],
  ["hel|lo", "Oh, hello", "Oh, hel|lo"],
  ["hello wor|ld", "hello big world", "hello big wor|ld"],
  ["one 2|2 three", "one three", "one |three"],
  ["|abc", "xabc", "|xabc"],
  ["ab|c", "", "|"],
])("%s, when the text becomes %j -> %s", (before, after, expected) => {
  const position = before.indexOf("|");
  const moved = moveCaret(before.replace("|", ""), after, position);
  expect(`${after.slice(0, moved)}|${after.slice(moved)}`).toBe(expected);
});
