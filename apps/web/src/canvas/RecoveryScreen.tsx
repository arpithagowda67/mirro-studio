import { useState } from "react";
import { Button, ErrorNote } from "../components/ui.tsx";
import { drawable, repairBoard, type ReadResult } from "./storage.ts";

interface RecoveryScreenProps {
  storageKey: string;
  damaged: Extract<ReadResult, { status: "damaged" }>;
  onRepaired(): void;
}

/** Shown instead of the canvas when the saved copy can't be read. Nothing changes until the user chooses. */
export function RecoveryScreen({ storageKey, damaged, onRepaired }: RecoveryScreenProps) {
  const [failed, setFailed] = useState(false);
  const readable = Object.keys(drawable(damaged.entries)).length;

  function download() {
    const url = URL.createObjectURL(new Blob([damaged.raw], { type: "application/json" }));
    const link = Object.assign(document.createElement("a"), { href: url, download: "mirro-board-damaged.json" });
    link.click();
    URL.revokeObjectURL(url);
  }
  const repair = (entries: typeof damaged.entries) => (repairBoard(storageKey, entries) ? onRepaired() : setFailed(true));

  return (
    <div className="mx-auto max-w-lg space-y-4 px-6 py-16">
      <h2 className="text-lg font-semibold">This board's saved copy is damaged</h2>
      <p className="text-sm text-muted">
        {readable > 0
          ? `${readable} object${readable === 1 ? "" : "s"} can still be read.`
          : "None of its objects can be read automatically."}{" "}
        Nothing has been changed. If you continue, this browser also keeps the damaged original.
      </p>
      {failed && (
        <ErrorNote>The original couldn't be backed up, so nothing was changed. This browser's storage may be full.</ErrorNote>
      )}
      <div className="flex flex-wrap gap-2">
        {readable > 0 && <Button onClick={() => repair(damaged.entries)}>Open what can be read</Button>}
        <Button variant="secondary" onClick={download}>
          Download damaged copy
        </Button>
        <Button variant="danger" onClick={() => repair({})}>
          Start with an empty board
        </Button>
      </div>
    </div>
  );
}
