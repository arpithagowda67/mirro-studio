import { createStore } from "zustand/vanilla";
import { zAbove } from "@mirro/board";
import { boundsOf, boundsOfAll, DEFAULT_SIZE, fitViewport, overlaps, toWorld } from "./geometry.ts";
import type { CanvasStore } from "./store.ts";
import type { Box } from "./types.ts";

// Speech becomes text here, and reviewed text becomes sticky notes. Only recognition on the person's own
// device is used: without it, browsers send the recording to their maker, so then there is no voice input.

export const LANGUAGES = [
  ["en-IN", "English (India)"],
  ["en-US", "English (US)"],
  ["en-GB", "English (UK)"],
  ["hi-IN", "Hindi"],
  ["es-ES", "Spanish"],
  ["fr-FR", "French"],
  ["de-DE", "German"],
] as const;

/** The part of the browser's speech recognition that is used. TypeScript doesn't know it yet. */
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally: boolean;
  onstart: (() => void) | null;
  onresult: ((event: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
interface Options {
  langs: string[];
  processLocally: true;
}
export interface RecognitionClass {
  new (): Recognition;
  available(options: Options): Promise<"available" | "downloadable" | "downloading" | "unavailable">;
  install(options: Options): Promise<boolean>;
}

/** Undefined in browsers that can't recognise speech on the device itself. */
export function deviceRecognition(): RecognitionClass | undefined {
  const found = (globalThis as { SpeechRecognition?: RecognitionClass }).SpeechRecognition;
  return found && "processLocally" in found.prototype && !!found.available && !!found.install ? found : undefined;
}

export interface VoiceState {
  lang: string;
  /** Whether this browser can recognise the language on this device. */
  support: "checking" | "ready" | "download" | "downloading" | "unsupported";
  /** `starting` is while the browser asks for the microphone, `stopping` while the last words are worked out. */
  status: "idle" | "starting" | "listening" | "stopping";
  /** What was recognised or typed so far. It is not on the board. */
  text: string;
  /** What is being heard right now. It may still change completely. */
  heard: string;
  problem: string | null;
}

const PROBLEMS: Record<string, string> = {
  "not-allowed": "The microphone is blocked. Allow it for this site in the browser's address bar, then try again.",
  "service-not-allowed": "This browser doesn't allow speech recognition here.",
  "audio-capture": "No microphone was found. Connect one, then try again.",
  "no-speech": "No speech was heard. Check the microphone, then try again.",
  "language-not-supported": "This language can't be recognised on this device.",
};
const DOWNLOAD_FAILED = "The language could not be downloaded. Check the connection, then try again.";
const joined = (...parts: string[]) => parts.map((part) => part.trim()).filter(Boolean).join("\n");

/** One person's voice input. Nothing in here knows the board, so speech alone can never change it. */
export function createVoice(Speech = deviceRecognition(), preferred = globalThis.navigator?.language, stopMs = 4000) {
  const lang = LANGUAGES.find(([code]) => code === preferred)?.[0] ?? "en-US";
  const state = createStore<VoiceState>(() => ({
    lang, support: Speech ? "checking" : "unsupported", status: "idle", text: "", heard: "", problem: null,
  }));
  const set = state.setState;
  const options = (): Options => ({ langs: [state.getState().lang], processLocally: true });
  let current: Recognition | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** Ends the recording and keeps every word heard. Anything the browser reports afterwards is ignored. */
  function finish(problem: string | null) {
    const ended = current;
    if (!ended) return;
    current = null;
    clearTimeout(timer);
    ended.onstart = ended.onresult = ended.onerror = ended.onend = null;
    ended.abort();
    set((s) => ({ status: "idle", text: joined(s.text, s.heard), heard: "", problem }));
  }

  async function check() {
    if (!Speech) return;
    const { lang } = state.getState();
    set({ support: "checking" });
    const found = await Speech.available(options()).catch(() => "unavailable");
    if (state.getState().lang !== lang) return;
    set({ support: found === "available" ? "ready" : found === "unavailable" ? "unsupported" : "download" });
  }

  return {
    state,
    check,
    setLang(lang: string) {
      if (current) return;
      set({ lang, problem: null });
      void check();
    },
    setText: (text: string) => set({ text }),
    async download() {
      if (!Speech || state.getState().support !== "download") return;
      const { lang } = state.getState();
      set({ support: "downloading", problem: null });
      const done = await Speech.install(options()).catch(() => false);
      if (state.getState().lang !== lang) return;
      set(done ? { support: "ready" } : { support: "download", problem: DOWNLOAD_FAILED });
    },
    /** The browser asks for the microphone here, and not before. */
    start() {
      const { support, status } = state.getState();
      if (!Speech || support !== "ready" || status !== "idle") return;
      const recognition = (current = new Speech());
      recognition.lang = state.getState().lang;
      recognition.processLocally = recognition.continuous = recognition.interimResults = true;
      let problem: string | null = null;
      recognition.onstart = () => state.getState().status === "starting" && set({ status: "listening" });
      // Every event brings the whole recording again, so replacing the text can't repeat anything.
      recognition.onresult = ({ results }) => {
        const all = Array.from(results);
        const of = (final: boolean) => all.filter((r) => r.isFinal === final).map((r) => r[0].transcript);
        set({ heard: joined(...of(true), of(false).join("")) });
      };
      recognition.onerror = ({ error }) => (problem = PROBLEMS[error] ?? "Speech recognition stopped working. Please try again.");
      recognition.onend = () => {
        const { status, heard } = state.getState();
        const nothing = heard ? null : PROBLEMS["no-speech"]!;
        finish(problem ?? (status === "stopping" ? nothing : "The recording was interrupted. Check the last words, or start again to add more."));
      };
      set({ status: "starting", problem: null, heard: "" });
      try {
        recognition.start();
      } catch {
        finish("Speech recognition could not start. Please try again.");
      }
    },
    stop() {
      const { status } = state.getState();
      if (!current || status === "stopping") return;
      // Not listening yet, so there is nothing to wait for.
      if (status === "starting") return finish(null);
      set({ status: "stopping" });
      current.stop();
      timer = setTimeout(() => finish(null), stopMs);
    },
    /** Switches the microphone off at once. The text stays for the next time. */
    close: () => finish(null),
    clear: () => set({ text: "", problem: null }),
  };
}
export type Voice = ReturnType<typeof createVoice>;

export const MAX_NOTES = 50;
export const MAX_TEXT = 10_000;

/** One note for each line that says something. */
export const noteTexts = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);

const GAP = 24;
/** The height a note needs. It is not on screen yet, so this is a careful estimate, never less than the usual height. */
const heightFor = (text: string) =>
  Math.max(DEFAULT_SIZE.sticky.h, 32 + 25 * text.split("\n").reduce((lines, line) => lines + Math.max(1, Math.ceil(line.length / 14)), 0));

/**
 * Puts reviewed texts on the board as sticky notes: one ordinary edit, so everyone sees them and one undo
 * takes them back. They go where the person is looking, or beside everything else if that place is taken.
 */
export function addNotes(store: CanvasStore, texts: string[]): boolean {
  const s = store.getState();
  if (s.readOnly || texts.length === 0 || texts.length > MAX_NOTES) return false;
  const { w } = DEFAULT_SIZE.sticky;
  const columns = Math.ceil(Math.sqrt(texts.length));
  const boxes: Box[] = [];
  let y = 0;
  for (let at = 0; at < texts.length; at += columns) {
    const row = texts.slice(at, at + columns).map(heightFor);
    boxes.push(...row.map((h, i) => ({ x: i * (w + GAP), y, w, h })));
    y += Math.max(...row) + GAP;
  }
  const size = boundsOfAll(boxes)!;
  const centre = toWorld({ x: s.screen.w / 2, y: s.screen.h / 2 }, s.viewport);
  const place = { ...size, x: centre.x - size.w / 2, y: centre.y - size.h / 2 };
  const others = Object.values(s.objects).map(boundsOf);
  if (others.some((o) => overlaps(o, place))) {
    const all = boundsOfAll(others)!;
    place.x = all.x + all.w + GAP * 2;
    place.y = all.y;
  }
  const notes = boxes.map((box, i) => ({ ...s.build("sticky", { ...box, x: place.x + box.x, y: place.y + box.y }), text: texts[i]! }));
  // One above the other, in the order they were spoken.
  const lowest = notes[0]!.z;
  notes.forEach((note, i) => (note.z = i === 0 ? lowest : zAbove(lowest, i)));
  s.setTool("select");
  s.edit(Object.fromEntries(notes.map((note) => [note.id, note])));
  store.setState((now) => ({ selected: notes.map((n) => n.id), viewport: fitViewport(place, now.screen) }));
  return true;
}
