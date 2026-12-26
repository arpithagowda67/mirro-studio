import { describe, expect, it } from "vitest";
import { isCanvasObject, LIMITS } from "@mirro/board";
import { drawBoard, fileName, pdfWithPicture, pictureScale, wrap } from "../src/canvas/exportBoard.ts";
import { boundsOf, contains, overlaps } from "../src/canvas/geometry.ts";
import { TEMPLATES, templateObjects } from "../src/canvas/templates.ts";
import type { CanvasObject } from "../src/canvas/types.ts";

/** Every character is 10 wide. */
const widthOf = (text: string) => text.length * 10;
const object = (id: string, more: Partial<CanvasObject> = {}): CanvasObject => ({ id, type: "sticky", x: 0, y: 0, w: 200, h: 200, z: 1, text: "", color: "yellow", ...more });

describe("export", () => {
  it("breaks lines between words, and inside a word only if it is too long", () => {
    expect(wrap("one two three", 70, widthOf)).toEqual(["one two", "three"]);
    expect(wrap("abcdefghij kl", 40, widthOf)).toEqual(["abcd", "efgh", "ij", "kl"]);
    expect(wrap("a\n\nb ", 40, widthOf)).toEqual(["a", "", "b"]);
  });

  it("draws every kind of object from back to front, with room around them", () => {
    const types = ["rect", "ellipse", "text", "connector", "sticky"] as const;
    const objects = [...types.map((type, i) => object(type, { type, x: i * 300 - 500, text: type, z: i })), object("frame", { type: "frame", x: -600, w: 900, text: "Title", z: 99 })];
    const { svg, width, height } = drawBoard(objects, widthOf)!;
    expect([width, height]).toEqual([1580, 280]);
    expect(svg).toContain('viewBox="-640 -40 1580 280"');
    for (const word of ["rect", "ellipse", "text", "sticky", "Title"]) expect(svg).toContain(`>${word}</tspan>`);
    expect(svg.indexOf(">Title<")).toBeLessThan(svg.indexOf(">rect<"));
    expect(svg).toContain("<polyline");
    expect(drawBoard([], widthOf)).toBeNull();
  });

  it("can't be broken by what someone writes on the board", () => {
    const { svg } = drawBoard([object("a", { w: 9000, text: '</text><script>alert("x")</script> & \u0000\u0007 \ud800 😀' })], widthOf)!;
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;/text&gt;&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp;");
    expect(svg).toContain("😀");
    expect(svg).not.toMatch(/[\u0000-\u0008]|[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  it("makes huge boards smaller, so that the browser can draw them", () => {
    expect(pictureScale({ width: 800, height: 600 })).toBe(2);
    for (const size of [{ width: 100_000, height: 500 }, { width: 11_000, height: 9_000 }]) {
      const scale = pictureScale(size);
      expect(Math.max(size.width, size.height) * scale).toBeLessThanOrEqual(8000.001);
      expect(size.width * size.height * scale ** 2).toBeLessThanOrEqual(40_000_001);
    }
  });

  it("writes a PDF whose table points at every part", () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
    const text = Buffer.from(pdfWithPicture(jpeg, { width: 20, height: 10 }, { width: 1000, height: 500 })).toString("latin1");
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain("/MediaBox [0 0 750 375]");
    const table = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(table, table + 4)).toBe("xref");
    const starts = [...text.slice(table).matchAll(/^(\d{10}) 00000 n /gm)].map((match) => Number(match[1]));
    expect(starts).toHaveLength(5);
    starts.forEach((start, i) => expect(text.slice(start, start + 7)).toBe(`${i + 1} 0 obj`));
  });

  it("names the file after the board", () => {
    expect(fileName("Plan: Q1/Q2  *final*", "pdf")).toBe("Plan Q1 Q2 final.pdf");
    expect(fileName("???", "png")).toBe("board.png");
  });
});

describe("templates", () => {
  it.each(TEMPLATES)("$name: valid objects with new IDs, notes inside their frames, nothing on top of each other", ({ id }) => {
    const objects = templateObjects(id, { x: 50, y: 70 }, 10);
    expect(objects.every((o) => isCanvasObject(o) && o.z > 10 && Math.abs(o.x) < LIMITS.coordinate)).toBe(true);
    expect(new Set([...objects, ...templateObjects(id)].map((o) => o.id)).size).toBe(objects.length * 2);
    expect(Math.min(...objects.map((o) => o.x))).toBe(50);
    const frames = objects.filter((o) => o.type === "frame");
    const rest = objects.filter((o) => o.type !== "frame");
    for (const note of rest.filter((o) => o.type === "sticky")) expect(frames.filter((frame) => contains(boundsOf(frame), boundsOf(note)))).toHaveLength(1);
    for (const list of [frames, rest]) list.forEach((a, i) => list.slice(i + 1).forEach((b) => expect(overlaps(boundsOf(a), boundsOf(b)), `${a.text} and ${b.text}`).toBe(false)));
  });
});
