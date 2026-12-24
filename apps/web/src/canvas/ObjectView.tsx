import { memo, useLayoutEffect, useRef } from "react";
import { moveCaret } from "./caret.ts";
import { boundsOf } from "./geometry.ts";
import { ELLIPSE_INSET, fitHeight, TEXT_PADDING } from "./measure.ts";
import { PALETTE } from "./palette.ts";
import { useCanvasStore } from "./store.ts";
import type { CanvasObject } from "./types.ts";

const MAX_TEXT = 5000;

const looks: Record<Exclude<CanvasObject["type"], "connector">, string> = {
  sticky: "items-start rounded-sm px-4 text-lg leading-snug shadow-[0_1px_2px_rgb(20_33_61/0.12),0_8px_16px_-6px_rgb(20_33_61/0.25)]",
  text: "items-start px-1 text-xl leading-snug",
  rect: "items-center rounded-lg border-2 px-3 text-center text-base leading-snug",
  ellipse: "items-center rounded-[50%] border-2 text-center text-base leading-snug",
  frame: "items-start rounded-lg border-2 px-3 text-base leading-snug font-medium",
};

/** Draws one object. Memoized: during a drag, only the objects that changed render again. */
export const ObjectView = memo(function ObjectView({ object, editing }: { object: CanvasObject; editing: boolean }) {
  if (object.type === "connector") return <Connector object={object} />;
  const { fill, ink } = PALETTE[object.color];
  const isText = object.type === "text";
  if (object.type === "frame") return <Frame object={object} editing={editing} />;
  return (
    <div
      data-object-id={object.id}
      data-type={object.type}
      style={{
        left: object.x,
        top: object.y,
        width: object.w,
        height: object.h,
        paddingBlock: TEXT_PADDING[object.type] / 2 - (object.type === "rect" ? 2 : 0),
        paddingInline: object.type === "ellipse" ? object.w * ELLIPSE_INSET : undefined,
        backgroundColor: isText ? undefined : fill,
        borderColor: ink,
        color: isText ? ink : undefined,
      }}
      className={`absolute flex ${looks[object.type]}`}
    >
      {editing ? (
        <TextEditor object={object} />
      ) : (
        <div data-text className="w-full min-w-0 break-words whitespace-pre-wrap">
          {object.text}
        </div>
      )}
    </div>
  );
});

/**
 * Its inside lets clicks through to the canvas, so notes in it can be box-selected. The title along
 * the top and the border take hold of the frame.
 */
function Frame({ object, editing }: { object: CanvasObject; editing: boolean }) {
  const { ink } = PALETTE[object.color];
  return (
    <div
      data-object-id={object.id}
      data-type="frame"
      style={{ left: object.x, top: object.y, width: object.w, height: object.h, borderColor: ink, color: ink }}
      className={`pointer-events-none absolute flex bg-white/70 ${looks.frame}`}
    >
      <svg aria-hidden className="absolute -inset-0.5 size-[calc(100%+4px)] overflow-visible">
        {/* Wider than the line, so it is easy to grab. */}
        <rect width="100%" height="100%" fill="none" stroke="transparent" strokeWidth={14} style={{ pointerEvents: "stroke" }} />
      </svg>
      <div className="pointer-events-auto relative -mx-3 min-w-0 grow px-3" style={{ paddingBlock: TEXT_PADDING.frame / 2 - 2 }}>
        {editing ? (
          <TextEditor object={object} />
        ) : (
          <div data-text className="w-full min-w-0 break-words whitespace-pre-wrap">
            {object.text || <span className="opacity-60">Frame</span>}
          </div>
        )}
      </div>
    </div>
  );
}

function TextEditor({ object }: { object: CanvasObject }) {
  const store = useCanvasStore();
  const ref = useRef<HTMLTextAreaElement>(null);
  /** The text and selection as the user last left them. */
  const caret = useRef({ text: object.text, start: 0, end: 0 });
  const noteCaret = ({ value, selectionStart, selectionEnd }: HTMLTextAreaElement) => {
    caret.current = { text: value, start: selectionStart, end: selectionEnd };
  };

  useLayoutEffect(() => {
    const input = ref.current!;
    input.focus({ preventScroll: true });
    input.select();
    noteCaret(input);
  }, []);

  /** Makes the field exactly as tall as its text. */
  function fitField() {
    const input = ref.current!;
    input.style.height = "0";
    input.style.height = `${input.scrollHeight}px`;
    return input.scrollHeight;
  }
  useLayoutEffect(() => {
    // Someone else changed the text, and the browser has put the caret at the end.
    const { text, start, end } = caret.current;
    if (text !== object.text) {
      const move = (position: number) => moveCaret(text, object.text, position);
      ref.current!.setSelectionRange(move(start), move(end));
      noteCaret(ref.current!);
    }
    fitField();
  }, [object.text, object.w]);

  return (
    <textarea
      ref={ref}
      rows={1}
      aria-label="Text"
      placeholder="Type something"
      maxLength={MAX_TEXT}
      value={object.text}
      onSelect={(event) => {
        // While someone else's change is being shown, the position is not the user's.
        if (event.currentTarget.value === caret.current.text) noteCaret(event.currentTarget);
      }}
      onChange={(event) => {
        noteCaret(event.currentTarget);
        store.getState().preview({ [object.id]: { text: event.target.value, h: fitHeight(object, fitField()) } });
      }}
      onBlur={() => store.getState().finishEdit()}
      onKeyDown={(event) => {
        // A title is one line, so Enter finishes it.
        const isDone = event.key === "Escape" || (event.key === "Enter" && object.type === "frame" && !event.nativeEvent.isComposing);
        if (!isDone) return;
        event.preventDefault();
        event.currentTarget.blur();
      }}
      className="block w-full min-w-0 cursor-text resize-none overflow-hidden bg-transparent break-words select-text placeholder:text-navy/40 outline-none"
      style={{ textAlign: "inherit" }}
    />
  );
}

const HEAD = 14;

function Connector({ object }: { object: CanvasObject }) {
  const { ink } = PALETTE[object.color];
  const box = boundsOf(object);
  const [x1, y1] = [object.x - box.x, object.y - box.y];
  const [x2, y2] = [x1 + object.w, y1 + object.h];
  const angle = Math.atan2(object.h, object.w);
  const corner = (turn: number) => `${x2 - HEAD * Math.cos(angle + turn)},${y2 - HEAD * Math.sin(angle + turn)}`;
  return (
    <svg
      data-object-id={object.id}
      data-type="connector"
      style={{ left: box.x, top: box.y }}
      width={Math.max(1, box.w)}
      height={Math.max(1, box.h)}
      className="pointer-events-none absolute overflow-visible"
    >
      {/* A wide invisible line makes the thin arrow easy to click. */}
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={18} style={{ pointerEvents: "stroke" }} />
      <g stroke={ink} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" fill="none">
        <line x1={x1} y1={y1} x2={x2} y2={y2} />
        <polyline points={`${corner(-0.5)} ${x2},${y2} ${corner(0.5)}`} />
      </g>
    </svg>
  );
}
