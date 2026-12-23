export interface Point {
  x: number;
  y: number;
}

export interface Box extends Point {
  w: number;
  h: number;
}

export const OBJECT_TYPES = ["sticky", "text", "rect", "ellipse", "connector"] as const;
export type ObjectType = (typeof OBJECT_TYPES)[number];

export const COLORS = ["yellow", "orange", "pink", "purple", "blue", "green", "slate"] as const;
export type Color = (typeof COLORS)[number];

/**
 * One thing on the board, in world coordinates. This plain data is the only source of truth;
 * the DOM is drawn from it.
 * A connector runs from (x, y) to (x + w, y + h), so its w and h may be negative.
 */
export interface CanvasObject extends Box {
  id: string;
  type: ObjectType;
  /** Stacking order: higher is in front. */
  z: number;
  text: string;
  color: Color;
}

export type Objects = Readonly<Record<string, CanvasObject>>;

/** The fields that can change after an object is created. */
export type ObjectFields = Omit<CanvasObject, "id" | "type">;

/** A whole object to add, some fields to change, or null to delete the object. */
export type Change = CanvasObject | Partial<ObjectFields> | null;
export type Changes = Record<string, Change>;

export type Tool = "select" | "hand" | ObjectType;

/** Maps world to screen: screen = world * zoom + (x, y). */
export interface Viewport extends Point {
  zoom: number;
}

export type Handle = "nw" | "ne" | "sw" | "se" | "e" | "start" | "end";
