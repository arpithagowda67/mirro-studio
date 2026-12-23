import type { Color } from "./types.ts";

/** `fill` is the light background, `ink` the dark shade for borders, arrows and text elements. */
export const PALETTE: Record<Color, { fill: string; ink: string }> = {
  yellow: { fill: "#fde68a", ink: "#a16207" },
  orange: { fill: "#fed7aa", ink: "#c2410c" },
  pink: { fill: "#fbcfe8", ink: "#be185d" },
  purple: { fill: "#ddd6fe", ink: "#6d28d9" },
  blue: { fill: "#bfdbfe", ink: "#1d4ed8" },
  green: { fill: "#bbf7d0", ink: "#15803d" },
  slate: { fill: "#e5e7eb", ink: "#14213d" },
};
