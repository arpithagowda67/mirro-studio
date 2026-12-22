import { useState, type FormEvent } from "react";
import { useSubmit } from "../lib/useSubmit.ts";
import { Button, Dialog, ErrorNote, Field } from "./ui.tsx";

interface NameDialogProps {
  title: string;
  label: string;
  action: string;
  initial?: string;
  maxLength: number;
  onSave(name: string): Promise<void>;
  onClose(): void;
}

/** Creates or renames a workspace or board. */
export function NameDialog({ title, label, action, initial = "", maxLength, onSave, onClose }: NameDialogProps) {
  const [name, setName] = useState(initial);
  const { busy, error, submit } = useSubmit();
  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void submit(() => onSave(name));
  }
  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label={label} value={name} onChange={(e) => setName(e.target.value)} maxLength={maxLength} required autoFocus />
        <ErrorNote>{error}</ErrorNote>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            {action}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
