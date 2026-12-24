import { useState } from "react";
import { useStore } from "zustand";
import { Button, Dialog, ErrorNote } from "../components/ui.tsx";
import { useSubmit } from "../lib/useSubmit.ts";
import { Notice, things } from "./BoardNotices.tsx";
import type { LiveBoard } from "./live.ts";
import { useCanvasStore } from "./store.ts";
import { deleteOldCopy, describeCopy, importOldCopy, isImported, readOldCopy, type ImportResult, type OldCopy } from "./oldCopy.ts";

function download(content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
  Object.assign(document.createElement("a"), { href: url, download: "mirro-board-old-copy.json" }).click();
  URL.revokeObjectURL(url);
}

function resultText({ added, known }: ImportResult): string {
  if (added === 0) return "Everything in the older copy had already been imported, so nothing was added.";
  const skipped = known > 0 ? ` ${things(known)} had been imported before and stayed as they are on the shared board.` : "";
  return `Imported ${things(added)} into the shared board.${skipped}`;
}

interface OldCopyNoticeProps {
  live: LiveBoard;
  boardId: string;
  storageKey: string;
}

/** Offers to import a copy of this board from before boards were shared. Nothing happens unless asked for. */
export function OldCopyNotice({ live, boardId, storageKey }: OldCopyNoticeProps) {
  const [copy, setCopy] = useState(() => readOldCopy(storageKey));
  const [imported, setImported] = useState(() => copy !== null && isImported(copy, live));
  const [result, setResult] = useState<ImportResult | null>(null);
  const [asking, setAsking] = useState(false);
  const { busy, error, submit } = useSubmit();
  const { fit } = useCanvasStore().getState();
  const editable = useStore(live.state, (s) => s.editable);
  if (!copy) return null;

  const failure = error && `${error} Your older copy is unchanged, and it is safe to try again.`;
  const runImport = () =>
    void submit(async () => {
      setResult(await importOldCopy(boardId, copy));
      setImported(true);
      setAsking(false);
    });

  return (
    <Notice>
      <p>{describe(copy, imported, result, editable)}</p>
      {!asking && <ErrorNote>{failure}</ErrorNote>}
      {!copy.damaged && !imported && editable && (
        <Button busy={busy} onClick={() => setAsking(true)}>
          Import…
        </Button>
      )}
      {/* Imported objects can be outside the part of the board that is on screen. */}
      {result && result.added > 0 && <Button onClick={fit}>Show the whole board</Button>}
      <Button variant="secondary" onClick={() => download(copy.raw)}>
        Download it
      </Button>
      {imported && (
        <Button
          variant="danger"
          onClick={() => {
            deleteOldCopy(storageKey, copy);
            setCopy(null);
          }}
        >
          Delete the older copy
        </Button>
      )}
      <Button variant="secondary" onClick={() => setCopy(null)}>
        Hide
      </Button>
      {asking && (
        <Dialog title="Import the older copy?" onClose={() => setAsking(false)}>
          <div className="space-y-3 text-sm">
            <p>
              This adds everything from the copy in this browser to the shared board: <strong>{describeCopy(copy)}</strong>.
            </p>
            <ul className="list-disc space-y-1 pl-5 text-muted">
              <li>Everyone who can open this board will see it.</li>
              <li>Nothing already on the board is changed. Imported objects may overlap it.</li>
              <li>Either everything is imported or nothing is.</li>
              <li>Undo doesn't take back an import, but you can delete the objects.</li>
              <li>The copy stays in this browser until you delete it yourself.</li>
            </ul>
            <ErrorNote>{failure}</ErrorNote>
          </div>
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAsking(false)}>
              {busy ? "Close" : "Cancel"}
            </Button>
            <Button busy={busy} onClick={runImport}>
              Import {things(copy.objects.length)}
            </Button>
          </div>
        </Dialog>
      )}
    </Notice>
  );
}

function describe(copy: OldCopy, imported: boolean, result: ImportResult | null, editable: boolean): string {
  if (imported) {
    const outcome = result ? resultText(result) : "Everything in this browser's older copy of this board has been imported.";
    return `${outcome} The older copy is still in this browser.`;
  }
  const intro = "This browser has an older copy of this board from before boards were shared";
  if (copy.damaged) return `${intro}, but it is damaged, so it can't be imported. It stays in this browser unchanged.`;
  const text = `${intro} (${things(copy.objects.length)}). It isn't part of the shared board, and it stays in this browser unchanged.`;
  return editable ? text : `${text} You need to be able to edit this board to import it.`;
}
