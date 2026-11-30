import { useState, type FormEvent } from 'react';
import { useMutation } from '@apollo/client/react';
import { CREATE_CLIENT_NOTE, UPDATE_CLIENT_NOTE } from '@/lib/graphql';
import type { ClientNote, ClientNoteType } from '@/types';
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
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';

// Client notes are scoped to a date window; a wide window shows every note.
const NOTES_FROM = '1970-01-01T00:00:00.000Z';
const NOTES_TO = '2999-12-31T00:00:00.000Z';

export { NOTES_FROM, NOTES_TO };

interface NoteFormState {
  type: ClientNoteType;
  title: string;
  body: string;
  startDate: string;
  endDate: string;
  url: string;
  status: string;
  result: string;
}

function emptyNoteForm(): NoteFormState {
  return {
    type: 'PROMO',
    title: '',
    body: '',
    startDate: new Date().toISOString().slice(0, 10),
    endDate: '',
    url: '',
    status: '',
    result: '',
  };
}

function noteToForm(note: ClientNote): NoteFormState {
  return {
    type: note.type,
    title: note.title,
    body: note.body,
    startDate: note.startDate.slice(0, 10),
    endDate: note.endDate ? note.endDate.slice(0, 10) : '',
    url: note.url ?? '',
    status: note.status ?? '',
    result: note.result ?? '',
  };
}

function toInstant(date: string) {
  return new Date(`${date}T00:00:00.000Z`).toISOString();
}

export function NoteDialog({
  clientId,
  note,
  onClose,
  onSaved,
}: {
  clientId: string;
  note: ClientNote | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<NoteFormState>(() => (note ? noteToForm(note) : emptyNoteForm()));
  const [error, setError] = useState<string | null>(null);
  const [createNote, { loading: creating }] = useMutation(CREATE_CLIENT_NOTE);
  const [updateNote, { loading: updating }] = useMutation(UPDATE_CLIENT_NOTE);
  const saving = creating || updating;
  const set = <K extends keyof NoteFormState>(key: K, value: NoteFormState[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.title.trim() || !form.body.trim() || !form.startDate) return;
    const variables = {
      type: form.type,
      title: form.title.trim(),
      body: form.body.trim(),
      startDate: toInstant(form.startDate),
      endDate: form.endDate ? toInstant(form.endDate) : null,
      url: form.url.trim() || null,
      status: form.status.trim() || null,
      result: form.result.trim() || null,
    };
    try {
      if (note) await updateNote({ variables: { id: note.id, ...variables } });
      else await createNote({ variables: { clientId, ...variables } });
      onSaved();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{note ? 'Edit note' : 'Add note'}</DialogTitle>
          <DialogDescription>
            Promotions and site tests that explain changes in this client&apos;s metrics.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="note-type">Type</Label>
              <Select
                id="note-type"
                value={form.type}
                onChange={(e) => set('type', e.target.value as ClientNoteType)}
              >
                <option value="PROMO">Promo</option>
                <option value="SITE_TEST">Site test</option>
                <option value="OTHER">Other</option>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="note-status">Status</Label>
              <Input
                id="note-status"
                placeholder="e.g. running, done"
                value={form.status}
                onChange={(e) => set('status', e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="note-title">Title</Label>
            <Input
              id="note-title"
              placeholder="e.g. Holiday sale 20% off"
              value={form.title}
              onChange={(e) => set('title', e.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="note-body">Details</Label>
            <Textarea
              id="note-body"
              placeholder="What changed and why it matters for the metrics"
              value={form.body}
              onChange={(e) => set('body', e.target.value)}
              required
            />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="note-start">Start date</Label>
              <Input
                id="note-start"
                type="date"
                value={form.startDate}
                onChange={(e) => set('startDate', e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="note-end">End date</Label>
              <Input
                id="note-end"
                type="date"
                value={form.endDate}
                onChange={(e) => set('endDate', e.target.value)}
              />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="note-url">Link</Label>
              <Input
                id="note-url"
                type="url"
                placeholder="https://"
                value={form.url}
                onChange={(e) => set('url', e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="note-result">Result</Label>
              <Input
                id="note-result"
                placeholder="e.g. +12% revenue"
                value={form.result}
                onChange={(e) => set('result', e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Saving…' : note ? 'Save note' : 'Add note'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
