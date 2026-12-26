import { ApiError } from "../lib/api.ts";
import { boundsOf, boundsOfAll } from "./geometry.ts";
import { byStackingOrder } from "./changes.ts";
import { ELLIPSE_INSET, TEXT_PADDING } from "./measure.ts";
import { PALETTE } from "./palette.ts";
import type { CanvasObject, ObjectType } from "./types.ts";

// Draws a board as an SVG file, and turns that into a PNG or a PDF. All of it happens in the browser.

const MARGIN = 40;
const FONT = 'Inter, ui-sans-serif, system-ui, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const NAVY = "#14213d";
/** Font size and weight as in ObjectView, where every line is 1.375 times as high as its text. */
const LINE = 1.375;
const FONTS: Record<Exclude<ObjectType, "connector">, { size: number; weight: number }> = {
  sticky: { size: 18, weight: 400 }, text: { size: 20, weight: 400 }, rect: { size: 16, weight: 400 }, ellipse: { size: 16, weight: 400 }, frame: { size: 16, weight: 500 },
};
const SIDE: Record<Exclude<ObjectType, "connector">, number> = { sticky: 16, text: 4, rect: 14, ellipse: 2, frame: 14 };

/** How wide a text is, in pixels. */
export type Measure = (text: string, size: number, weight: number) => number;

export function browserMeasure(): Measure {
  const context = document.createElement("canvas").getContext("2d")!;
  return (text, size, weight) => {
    context.font = `${weight} ${size}px ${FONT}`;
    return context.measureText(text).width;
  };
}

/** Breaks text into lines as the canvas does: between words, and within a word only if it is wider than a line. */
export function wrap(text: string, width: number, widthOf: (text: string) => number): string[] {
  return text.split("\n").flatMap((paragraph) => {
    const lines: string[] = [];
    let line = "";
    for (const part of paragraph.split(/(?<=\s)(?=\S)/)) {
      if (widthOf((line + part).trimEnd()) <= width) {
        line += part;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      for (const char of part) {
        if (line && widthOf((line + char).trimEnd()) > width) {
          lines.push(line);
          line = "";
        }
        line += char;
      }
    }
    return [...lines, line].map((done) => done.trimEnd());
  });
}

/** Some characters must be written differently, and control characters aren't allowed at all. */
const escapeXml = (text: string) =>
  text
    .replace(/[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);
const n = (value: number) => String(Math.round(value * 100) / 100);

function textOf(object: CanvasObject & { type: keyof typeof FONTS }, color: string, measure: Measure): string {
  if (!object.text.trim()) return "";
  const { type, x, y, w, h } = object;
  const { size, weight } = FONTS[type];
  const side = SIDE[type] + (type === "ellipse" ? w * ELLIPSE_INSET : 0);
  const lines = wrap(object.text, w - side * 2 + 0.5, (text) => measure(text, size, weight));
  const lineHeight = size * LINE;
  const isCentred = type === "rect" || type === "ellipse";
  const top = isCentred ? y + (h - lines.length * lineHeight) / 2 : y + TEXT_PADDING[type] / 2;
  const at = isCentred ? x + w / 2 : x + side;
  const spans = lines.map((line, i) => `<tspan x="${n(at)}" y="${n(top + (i + 0.5) * lineHeight + size * 0.36)}">${escapeXml(line)}</tspan>`);
  return `<text xml:space="preserve" font-size="${size}" font-weight="${weight}" fill="${color}"${isCentred ? ' text-anchor="middle"' : ""}>${spans.join("")}</text>`;
}

const HEAD = 14;
function draw(object: CanvasObject, measure: Measure): string {
  const { fill, ink } = PALETTE[object.color];
  const { x, y, w, h } = object;
  if (object.type === "connector") {
    const [endX, endY, angle] = [x + w, y + h, Math.atan2(h, w)];
    const corner = (turn: number) => `${n(endX - HEAD * Math.cos(angle + turn))},${n(endY - HEAD * Math.sin(angle + turn))}`;
    return (
      `<g stroke="${ink}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none">` +
      `<line x1="${n(x)}" y1="${n(y)}" x2="${n(endX)}" y2="${n(endY)}"/><polyline points="${corner(-0.5)} ${n(endX)},${n(endY)} ${corner(0.5)}"/></g>`
    );
  }
  const box = (inset: number) => `x="${n(x + inset)}" y="${n(y + inset)}" width="${n(Math.max(0, w - inset * 2))}" height="${n(Math.max(0, h - inset * 2))}"`;
  const shape = {
    sticky: `<rect ${box(0)} rx="4" fill="#14213d" fill-opacity="0.12" transform="translate(0 3)"/><rect ${box(0)} rx="4" fill="${fill}"/>`,
    text: "",
    rect: `<rect ${box(1)} rx="7" fill="${fill}" stroke="${ink}" stroke-width="2"/>`,
    ellipse: `<ellipse cx="${n(x + w / 2)}" cy="${n(y + h / 2)}" rx="${n(Math.max(0, w / 2 - 1))}" ry="${n(Math.max(0, h / 2 - 1))}" fill="${fill}" stroke="${ink}" stroke-width="2"/>`,
    frame: `<rect ${box(1)} rx="7" fill="#ffffff" fill-opacity="0.7" stroke="${ink}" stroke-width="2"/>`,
  }[object.type];
  const color = object.type === "text" || object.type === "frame" ? ink : NAVY;
  return shape + textOf(object as Parameters<typeof textOf>[0], color, measure);
}

export interface Drawing {
  svg: string;
  width: number;
  height: number;
}

/** The whole board as one picture. Null if there is nothing on it. */
export function drawBoard(objects: Iterable<CanvasObject>, measure: Measure): Drawing | null {
  const sorted = [...objects].sort(byStackingOrder);
  const bounds = boundsOfAll(sorted.map(boundsOf));
  if (!bounds) return null;
  const [width, height] = [Math.ceil(bounds.w + MARGIN * 2), Math.ceil(bounds.h + MARGIN * 2)];
  const [left, top] = [bounds.x - MARGIN, bounds.y - MARGIN];
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${n(left)} ${n(top)} ${width} ${height}" font-family="${escapeXml(FONT)}">` +
    `<rect x="${n(left)}" y="${n(top)}" width="${width}" height="${height}" fill="#faf8f4"/>${sorted.map((object) => draw(object, measure)).join("")}</svg>`;
  return { svg, width, height };
}

/** Browsers can't make a picture larger than this. A board that is larger gets a smaller scale. */
const MAX_SIDE = 8000;
const MAX_AREA = 40_000_000;
export const pictureScale = ({ width, height }: { width: number; height: number }) =>
  Math.min(2, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_AREA / (width * height)));

/** The drawing as an address for an image. Not a blob, which the website's security policy doesn't let images use. */
export const imageUrl = ({ svg }: Drawing) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

async function paint(drawing: Drawing, type: "image/png" | "image/jpeg"): Promise<{ blob: Blob; width: number; height: number }> {
  const image = new Image();
  image.src = imageUrl(drawing);
  const canvas = document.createElement("canvas");
  const scale = pictureScale(drawing);
  canvas.width = Math.max(1, Math.round(drawing.width * scale));
  canvas.height = Math.max(1, Math.round(drawing.height * scale));
  const blob = await image.decode().then(
    () => {
      canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
      return new Promise<Blob | null>((done) => canvas.toBlob(done, type, 0.92));
    },
    () => null,
  );
  if (!blob) throw new ApiError(0, "The browser couldn't draw a picture of this board. Try SVG instead.");
  return { blob, width: canvas.width, height: canvas.height };
}

/** The longest side of a PDF page that every program can show, in points. */
const MAX_PAGE = 14_000;

/** A PDF with one page, as large as the board, that shows a JPEG picture. */
export function pdfWithPicture(jpeg: Uint8Array, picture: { width: number; height: number }, board: { width: number; height: number }): Uint8Array<ArrayBuffer> {
  const points = Math.min(0.75, MAX_PAGE / Math.max(board.width, board.height));
  const [w, h] = [n(board.width * points), n(board.height * points)];
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const starts: number[] = [];
  let length = 0;
  const write = (part: string | Uint8Array) => {
    const bytes = typeof part === "string" ? encoder.encode(part) : part;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (...content: (string | Uint8Array)[]) => {
    starts.push(length);
    write(`${starts.length} 0 obj\n`);
    content.forEach(write);
    write("\nendobj\n");
  };
  const paint = `q ${w} 0 0 ${h} 0 0 cm /Board Do Q`;
  write("%PDF-1.4\n");
  object("<< /Type /Catalog /Pages 2 0 R >>");
  object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Board 4 0 R >> >> /Contents 5 0 R >>`);
  object(
    `<< /Type /XObject /Subtype /Image /Width ${picture.width} /Height ${picture.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
    jpeg,
    "\nendstream",
  );
  object(`<< /Length ${paint.length} >>\nstream\n${paint}\nendstream`);
  const table = length;
  write(`xref\n0 ${starts.length + 1}\n0000000000 65535 f \n${starts.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`);
  write(`trailer\n<< /Size ${starts.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`);
  const file = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    file.set(part, at);
    at += part.length;
  }
  return file;
}

export type ExportFormat = "png" | "svg" | "pdf";

export async function exportFile(drawing: Drawing, format: ExportFormat): Promise<Blob> {
  if (format === "svg") return new Blob([drawing.svg], { type: "image/svg+xml" });
  if (format === "png") return (await paint(drawing, "image/png")).blob;
  const picture = await paint(drawing, "image/jpeg");
  return new Blob([pdfWithPicture(new Uint8Array(await picture.blob.arrayBuffer()), picture, drawing)], { type: "application/pdf" });
}

/** A board's title as a file name that every system accepts. */
export const fileName = (title: string, format: ExportFormat) =>
  `${title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+|\.+$/g, "").slice(0, 80) || "board"}.${format}`;

export function download(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  // The browser has to have begun reading it.
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
}
