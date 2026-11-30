import { useState } from 'react';
import { ExternalLink, Pencil, Plus, StickyNote, Trash2 } from 'lucide-react';
import type { ClientNote } from '@/types';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Section } from '@/components/ui/section';
import { Select } from '@/components/ui/select';
import { NOTE_TYPE_LABEL } from './note-types';

export interface NotesTabProps {
  notes: ClientNote[];
  onAddNote: () => void;
  onEditNote: (note: ClientNote) => void;
  onDeleteNote: (id: string) => void;
}

const noteDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });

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
        action={
          <Button size="sm" onClick={onAddNote}>
            <Plus className="size-4" aria-hidden />
            Add note
          </Button>
        }
      >
        {notes.length > 0 && (
          <div className="mb-3 max-w-40">
            <Select value={filterType} onChange={(event) => setFilterType(event.target.value)} aria-label="Filter notes by type">
              <option value="ALL">All types</option>
              <option value="PROMO">Promotions</option>
              <option value="SITE_TEST">Site tests</option>
              <option value="OTHER">Other</option>
            </Select>
          </div>
        )}
        {filteredNotes.length === 0 ? (
          <EmptyState icon={<StickyNote aria-hidden />}
            title={notes.length === 0 ? 'No notes yet' : 'No notes match this type'}
            description={notes.length === 0 ? 'Record a promotion, site test, or outage to add context to daily performance.' : undefined}
            action={notes.length > 0 && <Button variant="outline" size="sm" onClick={() => setFilterType('ALL')}>Clear filter</Button>} />
        ) : (
          <div className="divide-y overflow-y-auto">
            {filteredNotes.map((note) => (
              <article key={note.id} className="flex items-start justify-between gap-2 py-4 first:pt-1 sm:gap-4">
                <div className="min-w-0 space-y-1.5 wrap-anywhere">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{NOTE_TYPE_LABEL[note.type]}</span>
                    <span>·</span>
                    <time dateTime={note.startDate}>{noteDate.format(new Date(note.startDate))}</time>
                    {note.endDate && (
                      <>
                        <span>–</span>
                        <time dateTime={note.endDate}>{noteDate.format(new Date(note.endDate))}</time>
                      </>
                    )}
                    {note.status && (
                      <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium">
                        {note.status}
                      </span>
                    )}
                  </div>
                  <h3 className="text-sm font-medium">{note.title}</h3>
                  <p className="text-sm leading-relaxed text-muted-foreground whitespace-pre-wrap">{note.body}</p>
                  {note.result && (
                    <p className="text-xs font-medium text-accent-blue">Result: {note.result}</p>
                  )}
                  {note.url && (
                    <a
                      href={note.url}
                      target="_blank"
                      rel="noreferrer"
                      title={note.url}
                      className="inline-flex items-center gap-1 text-xs font-medium text-accent-blue underline-offset-4 hover:underline"
                    >
                      View reference <ExternalLink aria-hidden className="size-3" />
                      <span className="sr-only"> (opens in a new tab)</span>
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
                    className="text-muted-foreground hover:text-destructive"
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
