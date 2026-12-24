export { COLORS, OLD_COPY_TYPES } from "@mirro/board";
export type { Box, CanvasObject, Change, Changes, Color, ObjectFields, Objects, ObjectType } from "@mirro/board";
import type { ObjectType } from "@mirro/board";

export interface Point {
  x: number;
  y: number;
}

export type Tool = "select" | "hand" | ObjectType;

/** Maps world to screen: screen = world * zoom + (x, y). */
export interface Viewport extends Point {
  zoom: number;
}

export type Handle = "nw" | "ne" | "sw" | "se" | "e" | "start" | "end";
