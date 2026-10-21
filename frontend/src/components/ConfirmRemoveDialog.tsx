import { useState, type FormEvent } from 'react';
import { confirmNameMatches } from '@/lib/removal';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface ConfirmRemoveDialogProps {
  title: string;
  notes: string[];
  confirmLabel: string;
  /** When set, the user has to type this exactly before the button enables. */
  typeToConfirm?: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

/** Plain-words confirmation before anything is deleted. Errors stay in the dialog so the user can retry or cancel. */
export function ConfirmRemoveDialog({
  title,
  notes,
  confirmLabel,
  typeToConfirm,
  onConfirm,
  onClose,
}: ConfirmRemoveDialogProps) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = typeToConfirm === undefined || confirmNameMatches(typed, typeToConfirm);

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    try {
      setBusy(true);
      setError(null);
      await onConfirm();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription asChild>
            <ul className="list-disc space-y-1.5 pl-4 text-left">
              {notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={confirm} className="space-y-4">
          {typeToConfirm !== undefined && (
            <div className="space-y-1.5">
              <Label htmlFor="confirm-remove-name">
                Type <span className="font-semibold">{typeToConfirm}</span> to confirm
              </Label>
              <Input
                id="confirm-remove-name"
                autoFocus
                autoComplete="off"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
              />
            </div>
          )}
          {error && (
            <p
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
            >
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={!ready || busy}>
              {busy ? 'Removing…' : confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
