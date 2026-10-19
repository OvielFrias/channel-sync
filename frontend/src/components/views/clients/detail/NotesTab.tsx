import { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import type { ClientNote } from '@/types';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/section';

export interface NotesTabProps {
  notes: ClientNote[];
  onAddNote: () => void;
  onEditNote: (note: ClientNote) => void;
  onDeleteNote: (id: string) => void;
}

const NOTE_TYPE_LABEL: Record<ClientNote['type'], string> = {
  PROMO: 'Promo',
  SITE_TEST: 'Site test',
  OTHER: 'Other',
};

export function NotesTab({
  notes,
  onAddNote,
  onEditNote,
  onDeleteNote,
}: NotesTabProps) {
  const [filterType, setFilterType] = useState<string>('ALL');

  const filteredNotes = notes.filter((n) => filterType === 'ALL' || n.type === filterType);

  return (
    <div className="flex flex-col gap-4 lg:min-h-0 lg:flex-1">
      <Section
        fill
        title="Notes & timeline events"
        description="Record promotions, redesigns, pricing changes, and outages to explain swings in blended metrics."
        action={
          <div className="flex items-center gap-2">
            <select
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
              className="h-8 rounded-md border bg-background px-2 text-xs"
              aria-label="Filter notes by type"
            >
              <option value="ALL">All types</option>
              <option value="PROMO">Promotions</option>
              <option value="SITE_TEST">Site tests</option>
              <option value="OTHER">Other</option>
            </select>
            <Button size="sm" onClick={onAddNote}>
              <Plus className="size-4" />
              Add note
            </Button>
          </div>
        }
      >
        {filteredNotes.length === 0 ? (
          <div className="py-12 text-center text-sm text-muted-foreground">
            {notes.length === 0
              ? 'No notes yet. Add your first note to give context to your daily charts.'
              : 'No notes match the selected type filter.'}
          </div>
        ) : (
          <div className="divide-y overflow-y-auto">
            {filteredNotes.map((note) => (
              <article key={note.id} className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{NOTE_TYPE_LABEL[note.type]}</span>
                    <span>·</span>
                    <span>{new Date(note.startDate).toLocaleDateString()}</span>
                    {note.endDate && (
                      <>
                        <span>–</span>
                        <span>{new Date(note.endDate).toLocaleDateString()}</span>
                      </>
                    )}
                    {note.status && (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-mono">
                        {note.status}
                      </span>
                    )}
                  </div>
                  <h3 className="text-sm font-medium">{note.title}</h3>
                  <p className="text-sm text-muted-foreground whitespace-pre-wrap">{note.body}</p>
                  {note.result && (
                    <p className="text-xs font-medium text-accent-blue">Result: {note.result}</p>
                  )}
                  {note.url && (
                    <a
                      href={note.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-block break-all text-xs text-accent-blue underline-offset-4 hover:underline"
                    >
                      {note.url}
                    </a>
                  )}
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Edit note"
                    onClick={() => onEditNote(note)}
                  >
                    <Pencil className="size-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Delete note"
                    onClick={() => onDeleteNote(note.id)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </article>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
