import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { confirmNameMatches } from '../lib/removal';

interface Props {
  title: string;
  notes: string[];
  confirmLabel: string;
  /** When set, the user has to type this exactly before the button enables. */
  typeToConfirm?: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

/** Plain-words confirmation before anything is deleted. Errors stay in the dialog so the user can retry or cancel. */
export function ConfirmRemoveDialog({ title, notes, confirmLabel, typeToConfirm, onConfirm, onClose }: Props) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = typeToConfirm === undefined || confirmNameMatches(typed, typeToConfirm);

  const confirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    try {
      setBusy(true);
      setError(null);
      await onConfirm();
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[#23304a] bg-[#111827] p-6 shadow-2xl">
          <Dialog.Title className="text-lg font-bold text-white">{title}</Dialog.Title>
          <Dialog.Description asChild>
            <ul className="mt-3 list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-[#cfe0ff]">
              {notes.map((note) => <li key={note}>{note}</li>)}
            </ul>
          </Dialog.Description>

          <form onSubmit={confirm} className="mt-4 space-y-4">
            {typeToConfirm !== undefined && (
              <div>
                <label className="block text-xs font-semibold text-[#cfe0ff]">
                  Type <span className="text-white">{typeToConfirm}</span> to confirm
                </label>
                <input type="text" autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2.5 text-xs text-white focus:border-[#ff5d6c] focus:outline-none" />
              </div>
            )}
            {error && (
              <div className="rounded-lg border border-[#ff5d6c]/40 bg-[#ff5d6c]/10 p-3 text-xs text-[#ff9aa4]">{error}</div>
            )}
            <div className="flex justify-end gap-2">
              <Dialog.Close asChild>
                <button type="button" disabled={busy} className="rounded-lg px-4 py-2 text-xs font-medium text-[#8b9cba] hover:text-white disabled:opacity-50">
                  Cancel
                </button>
              </Dialog.Close>
              <button type="submit" disabled={!ready || busy}
                className="rounded-lg bg-[#ff5d6c] px-4 py-2 text-xs font-semibold text-white hover:bg-[#e94a5a] disabled:opacity-40">
                {busy ? 'Removing...' : confirmLabel}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
