export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const OBJECT_TYPES = ["sticky", "text", "rect", "ellipse", "connector", "frame"] as const;
export type ObjectType = (typeof OBJECT_TYPES)[number];
/** The types that existed before boards were shared, so the only ones an old browser copy can hold. */
export const OLD_COPY_TYPES = ["sticky", "text", "rect", "ellipse", "connector"] as const satisfies readonly ObjectType[];

export const COLORS = ["yellow", "orange", "pink", "purple", "blue", "green", "slate"] as const;
export type Color = (typeof COLORS)[number];

/**
 * One thing on the board, as plain data in world coordinates.
 * A connector runs from (x, y) to (x + w, y + h), so its w and h may be negative.
 * A frame's text is its title. It holds no list of its contents: what lies inside it is inside it.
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

/** True if every field this version needs is present and sensible. Extra fields are allowed. */
export function isCanvasObject(value: unknown): value is CanvasObject {
  if (!value || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    typeof o.text === "string" &&
    [o.x, o.y, o.w, o.h, o.z].every(Number.isFinite) &&
    (OBJECT_TYPES as readonly unknown[]).includes(o.type) &&
    (COLORS as readonly unknown[]).includes(o.color)
  );
}

const isFrame = (o: CanvasObject) => Number(o.type === "frame");
/** Back to front, with all frames at the back. Equal z values are ordered by ID, so every browser draws the same order. */
export const byStackingOrder = (a: CanvasObject, b: CanvasObject) => isFrame(b) - isFrame(a) || a.z - b.z || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
