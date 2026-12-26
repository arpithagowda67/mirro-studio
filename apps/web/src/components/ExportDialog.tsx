import { FileImage, FileText, FileType } from "lucide-react";
import { useMemo, useState } from "react";
import { browserMeasure, download, drawBoard, exportFile, fileName, imageUrl, pictureScale, type ExportFormat } from "../canvas/exportBoard.ts";
import type { Objects } from "../canvas/types.ts";
import { useSubmit } from "../lib/useSubmit.ts";
import { Dialog, ErrorNote } from "./ui.tsx";

const FORMATS: { format: ExportFormat; name: string; text: string; icon: typeof FileText }[] = [
  { format: "png", name: "PNG", text: "A picture for chats and slides", icon: FileImage },
  { format: "svg", name: "SVG", text: "Stays sharp at any size", icon: FileType },
  { format: "pdf", name: "PDF", text: "One page to print or send", icon: FileText },
];

/** Saves the whole board as a file. It is made in the browser and goes nowhere else. */
export function ExportDialog({ title, objects, onClose }: { title: string; objects: Objects; onClose(): void }) {
  const drawing = useMemo(() => drawBoard(Object.values(objects), browserMeasure()), [objects]);
  const [making, setMaking] = useState<ExportFormat | null>(null);
  const { busy, error, submit } = useSubmit();
  const preview = useMemo(() => drawing && imageUrl(drawing), [drawing]);

  return (
    <Dialog title="Export board" onClose={onClose}>
      {!drawing ? (
        <p className="text-sm text-muted">This board is empty, so there is nothing to export yet.</p>
      ) : (
        <div className="space-y-4">
          <div className="grid h-56 place-items-center overflow-hidden rounded-xl border border-line bg-paper p-2">
            <img src={preview!} alt="Preview of the exported board" className="max-h-52 max-w-full object-contain" />
          </div>
          <div className="grid grid-cols-3 gap-3">
            {FORMATS.map(({ format, name, text, icon: Icon }) => (
              <button
                key={format}
                type="button"
                disabled={busy}
                aria-label={`Download ${name}`}
                onClick={() => {
                  setMaking(format);
                  void submit(async () => download(await exportFile(drawing, format), fileName(title, format)));
                }}
                className="flex flex-col items-start rounded-xl border border-line p-3 text-left transition hover:border-brand hover:bg-brand-pale focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-60"
              >
                <Icon size={22} className="mb-2 text-brand" aria-hidden />
                <span className="block text-sm font-semibold">{busy && making === format ? "Preparing…" : name}</span>
                <span className="block text-xs text-muted">{text}</span>
              </button>
            ))}
          </div>
          {pictureScale(drawing) < 0.6 && <p className="text-xs text-muted">This board is very large, so small text may be hard to read in PNG and PDF. SVG stays sharp.</p>}
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
    </Dialog>
  );
}
