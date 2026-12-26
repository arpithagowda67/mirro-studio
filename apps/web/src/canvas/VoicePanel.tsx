import { Mic, Square, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useStore } from "zustand";
import { Button, ErrorNote, inputClass } from "../components/ui.tsx";
import { useCanvasStore } from "./store.ts";
import { addNotes, LANGUAGES, MAX_NOTES, MAX_TEXT, noteTexts, type Voice } from "./voice.ts";

/** Speak, check the text, then make notes of it. The board stays as it is until the last step. */
export function VoicePanel({ voice, onClose }: { voice: Voice; onClose(): void }) {
  const store = useCanvasStore();
  const { lang, support, status, text, heard, problem } = useStore(voice.state);
  const area = useRef<HTMLTextAreaElement>(null);
  const recording = status !== "idle";
  const shown = recording ? [text.trimEnd(), heard].filter(Boolean).join("\n") : text;
  const notes = noteTexts(text);
  const tooLong = text.length > MAX_TEXT;

  useEffect(() => {
    void voice.check();
    return voice.close;
  }, [voice]);
  // Keep the latest words in view.
  useEffect(() => {
    if (recording && area.current) area.current.scrollTop = area.current.scrollHeight;
  }, [recording, shown]);

  function create(texts: string[]) {
    if (recording || !addNotes(store, texts)) return;
    voice.clear();
    onClose();
  }

  return (
    <section
      aria-label="Voice notes"
      // The canvas listens on the window. Keys pressed in here are not meant for it.
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") onClose();
      }}
      className="absolute inset-x-2 bottom-16 z-10 flex max-h-[calc(100%-5rem)] flex-col gap-3 overflow-y-auto rounded-2xl border border-line bg-white p-4 shadow-xl sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-20 sm:max-h-[calc(100%-1rem)] sm:w-88 sm:-translate-y-1/2"
    >
      <header className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold">
          <Mic size={16} aria-hidden /> Voice notes
        </h2>
        <button type="button" aria-label="Close voice notes" onClick={onClose} className="rounded-lg p-1 hover:bg-paper">
          <X size={18} aria-hidden />
        </button>
      </header>

      <select aria-label="Language you speak" value={lang} disabled={recording || support === "downloading"} onChange={(event) => voice.setLang(event.target.value)} className={inputClass}>
        {LANGUAGES.map(([code, name]) => (
          <option key={code} value={code}>
            {name}
          </option>
        ))}
      </select>

      {support === "unsupported" ? (
        <p role="status" className="rounded-lg bg-paper px-3 py-2 text-sm">
          This browser can't recognise this language on your device, so voice input is off. It works in current Google Chrome on a
          computer. You can still type or paste your notes below.
        </p>
      ) : support === "download" || support === "downloading" ? (
        <div className="space-y-2">
          <p className="text-sm text-muted">Chrome needs to download this language once (about a minute), so that it can recognise speech on your device.</p>
          <Button busy={support === "downloading"} onClick={() => void voice.download()}>
            {support === "downloading" ? "Downloading…" : "Download language"}
          </Button>
        </div>
      ) : recording ? (
        <div className="flex items-center gap-3">
          <Button variant="danger" disabled={status === "stopping"} onClick={voice.stop}>
            <Square size={14} aria-hidden /> Stop
          </Button>
          <p role="status" className="flex items-center gap-2 text-sm font-medium">
            {status === "listening" && <span className="size-2.5 animate-pulse rounded-full bg-red-600" aria-hidden />}
            {status === "starting" ? "Allow the microphone to begin…" : status === "listening" ? "Listening… speak now" : "Finishing…"}
          </p>
        </div>
      ) : (
        <Button disabled={support === "checking"} onClick={voice.start}>
          <Mic size={16} aria-hidden /> {text.trim() ? "Record more" : "Start recording"}
        </Button>
      )}
      <ErrorNote>{problem}</ErrorNote>

      <label className="block text-sm font-medium">
        Check the text
        <textarea
          ref={area}
          rows={5}
          value={shown}
          readOnly={recording}
          onChange={(event) => voice.setText(event.target.value)}
          placeholder="Your words appear here. Each line can become its own note."
          className={`${inputClass} mt-1.5 resize-y font-normal`}
        />
      </label>
      {tooLong && <ErrorNote>{`This is too long. Use at most ${MAX_TEXT.toLocaleString("en")} characters.`}</ErrorNote>}
      {notes.length > MAX_NOTES && <p className="text-sm text-muted">At most {MAX_NOTES} notes can be made at once.</p>}
      <div className="flex flex-wrap gap-2">
        <Button disabled={recording || tooLong || notes.length === 0} onClick={() => create([text.trim()])}>
          Create one note
        </Button>
        {notes.length > 1 && (
          <Button variant="secondary" disabled={recording || tooLong || notes.length > MAX_NOTES} onClick={() => create(notes)}>
            Create {notes.length} notes
          </Button>
        )}
        {notes.length > 0 && (
          <Button variant="secondary" disabled={recording} onClick={voice.clear}>
            Clear
          </Button>
        )}
      </div>
      <p className="text-xs text-muted">
        {support !== "unsupported" && "Speech is recognised on your device. Mirro never receives or stores the recording. "}
        Nothing is added to the board until you create the notes. Your words become new notes; they can't change a note that is already there.
      </p>
    </section>
  );
}
