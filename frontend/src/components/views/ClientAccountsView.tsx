import { useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { ChevronLeft, Megaphone, Pencil, Plus, Store, Trash2 } from 'lucide-react';
import {
  GET_CLIENTS,
  GET_INTEGRATIONS,
  CREATE_CLIENT,
  UPDATE_CLIENT,
  CREATE_INTEGRATION,
  SET_INTEGRATION_ENABLED,
  GET_META_AD_ACCOUNTS,
  LINK_META_AD_ACCOUNT,
  SYNC_META_INSIGHTS,
  GET_CLIENT_NOTES,
  CREATE_CLIENT_NOTE,
  UPDATE_CLIENT_NOTE,
  DELETE_CLIENT_NOTE,
} from '../../lib/graphql';
import { useAuth } from '../../context/AuthContext';
import type { Client, ClientNote, ClientNoteType, Integration, MetaAdAccount } from '../../types';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';

const TIMEZONES = [
  { value: 'America/Denver', label: 'America/Denver (Mountain)' },
  { value: 'America/New_York', label: 'America/New_York (Eastern)' },
  { value: 'America/Chicago', label: 'America/Chicago (Central)' },
  { value: 'America/Los_Angeles', label: 'America/Los_Angeles (Pacific)' },
  { value: 'UTC', label: 'UTC' },
];

// Client notes are scoped to a date window; a wide window shows every note.
const NOTES_FROM = '1970-01-01T00:00:00.000Z';
const NOTES_TO = '2999-12-31T00:00:00.000Z';

const NOTE_TYPE_LABEL: Record<ClientNoteType, string> = {
  PROMO: 'Promo',
  SITE_TEST: 'Site test',
  OTHER: 'Other',
};
const NOTE_TYPE_VARIANT: Record<ClientNoteType, 'default' | 'secondary' | 'outline'> = {
  PROMO: 'default',
  SITE_TEST: 'secondary',
  OTHER: 'outline',
};

type Tone = 'success' | 'error';

function Alert({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <div
      className={cn(
        'rounded-lg border p-3 text-sm',
        tone === 'success'
          ? 'border-success/40 bg-success/10 text-success'
          : 'border-destructive/40 bg-destructive/10 text-destructive',
      )}
    >
      {children}
    </div>
  );
}

function Switch({
  checked,
  onCheckedChange,
  label,
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors',
        checked ? 'bg-primary' : 'bg-input',
      )}
    >
      <span
        className={cn(
          'size-4 rounded-full bg-background shadow transition-transform',
          checked ? 'translate-x-4' : 'translate-x-0.5',
        )}
      />
    </button>
  );
}

function PlatformIcon({ platform, className }: { platform: string; className?: string }) {
  return platform === 'shopify' ? (
    <Store className={className} />
  ) : (
    <Megaphone className={className} />
  );
}

function PlatformIcons({ clientId }: { clientId: string }) {
  const { data } = useQuery<{ integrations: Integration[] }>(GET_INTEGRATIONS, {
    variables: { clientId },
  });
  const platforms = Array.from(new Set((data?.integrations ?? []).map((i) => i.platform)));
  if (platforms.length === 0) return null;
  return (
    <span className="flex items-center gap-1 text-muted-foreground">
      {platforms.map((platform) => (
        <PlatformIcon key={platform} platform={platform} className="size-3.5" />
      ))}
    </span>
  );
}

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

function NoteDialog({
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
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{note ? 'Edit note' : 'Add note'}</DialogTitle>
          <DialogDescription>
            Promotions and site tests that explain changes in this client&apos;s metrics.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && <Alert tone="error">{error}</Alert>}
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

export function ClientAccountsView() {
  const { isAdmin } = useAuth();
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [mobileDetail, setMobileDetail] = useState(false);
  const [status, setStatus] = useState<{ tone: Tone; text: string } | null>(null);

  // Client create form
  const [showAddClient, setShowAddClient] = useState(false);
  const [clientName, setClientName] = useState('');
  const [clientTz, setClientTz] = useState('America/Denver');

  // Integration form
  const [showAddIntegration, setShowAddIntegration] = useState(false);
  const [intPlatform, setIntPlatform] = useState('shopify');
  const [intAccount, setIntAccount] = useState('');
  const [intTimezone, setIntTimezone] = useState('UTC');
  const [metaAccountId, setMetaAccountId] = useState('');
  const [editTz, setEditTz] = useState('');
  const [syncingId, setSyncingId] = useState<string | null>(null);

  // Note dialog
  const [noteDialog, setNoteDialog] = useState<{ note: ClientNote | null } | null>(null);

  const { data: clientsData, loading: clientsLoading, refetch: refetchClients } = useQuery<{
    clients: Client[];
  }>(GET_CLIENTS, { variables: { limit: 100 } });

  const clients = clientsData?.clients ?? [];
  const activeClientId = selectedClientId || (clients.length > 0 ? clients[0].id : null);
  const activeClient = clients.find((c) => c.id === activeClientId) ?? null;

  const { data: intData, refetch: refetchInts } = useQuery<{ integrations: Integration[] }>(
    GET_INTEGRATIONS,
    { variables: { clientId: activeClientId }, skip: !activeClientId },
  );
  const integrations = intData?.integrations ?? [];

  const { data: notesData, refetch: refetchNotes } = useQuery<{ clientNotes: ClientNote[] }>(
    GET_CLIENT_NOTES,
    {
      variables: { clientId: activeClientId, from: NOTES_FROM, to: NOTES_TO },
      skip: !activeClientId,
    },
  );
  const notes = notesData?.clientNotes ?? [];

  // Meta ad accounts come from the agency token, so the admin picks one instead of typing IDs.
  const isMetaForm = showAddIntegration && intPlatform === 'meta_ads';
  const { data: metaData, error: metaError } = useQuery<{ metaAdAccounts: MetaAdAccount[] }>(
    GET_META_AD_ACCOUNTS,
    { skip: !isAdmin || !isMetaForm, fetchPolicy: 'network-only' },
  );
  const metaAccounts = metaData?.metaAdAccounts ?? [];

  const [createClient] = useMutation(CREATE_CLIENT);
  const [updateClient] = useMutation(UPDATE_CLIENT);
  const [createIntegration] = useMutation(CREATE_INTEGRATION);
  const [setIntegrationEnabled] = useMutation(SET_INTEGRATION_ENABLED);
  const [linkMetaAdAccount] = useMutation(LINK_META_AD_ACCOUNT);
  const [syncMeta] = useMutation<{ syncMetaInsights: number }>(SYNC_META_INSIGHTS);
  const [deleteNote] = useMutation(DELETE_CLIENT_NOTE);

  const flash = (tone: Tone, text: string, clearMs = 0) => {
    setStatus({ tone, text });
    if (clearMs) setTimeout(() => setStatus(null), clearMs);
  };

  const selectClient = (id: string) => {
    setSelectedClientId(id);
    setEditTz('');
    setMobileDetail(true);
  };

  const handleCreateClient = async (e: FormEvent) => {
    e.preventDefault();
    if (!clientName.trim()) return;
    try {
      await createClient({ variables: { name: clientName, reportingTimezone: clientTz } });
      setClientName('');
      setShowAddClient(false);
      flash('success', 'Client created.', 3000);
      await refetchClients();
    } catch (err: any) {
      flash('error', `Error: ${err.message}`);
    }
  };

  const handleUpdateClient = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeClient) return;
    try {
      await updateClient({
        variables: {
          id: activeClient.id,
          name: activeClient.name,
          reportingTimezone: editTz || activeClient.reportingTimezone,
        },
      });
      flash('success', 'Client updated.', 3000);
      setEditTz('');
      await refetchClients();
    } catch (err: any) {
      flash('error', `Error: ${err.message}`);
    }
  };

  const handleCreateIntegration = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeClientId) return;
    if (intPlatform === 'meta_ads') {
      if (!metaAccountId) return;
      try {
        await linkMetaAdAccount({ variables: { clientId: activeClientId, adAccountId: metaAccountId } });
        setMetaAccountId('');
        setShowAddIntegration(false);
        flash('success', 'Meta ad account linked. Use "Sync last 7 days" to pull data.', 5000);
        await refetchInts();
      } catch (err: any) {
        flash('error', `Error: ${err.message}`);
      }
      return;
    }
    if (!intAccount.trim()) return;
    try {
      await createIntegration({
        variables: {
          clientId: activeClientId,
          platform: intPlatform,
          sourceAccountId: intAccount,
          sourceTimezone: intTimezone,
        },
      });
      setIntAccount('');
      setShowAddIntegration(false);
      flash('success', 'Integration created.', 3000);
      await refetchInts();
    } catch (err: any) {
      flash('error', `Error: ${err.message}`);
    }
  };

  const handleSyncMeta = async (id: string) => {
    try {
      setSyncingId(id);
      flash('success', 'Pulling the last 7 days from Meta…');
      const res = await syncMeta({ variables: { integrationId: id, isMock: false } });
      flash('success', `Stored ${res.data?.syncMetaInsights ?? 0} daily Meta metrics.`);
    } catch (err: any) {
      flash('error', `Error: ${err.message}`);
    } finally {
      setSyncingId(null);
    }
  };

  const handleToggleIntegration = async (id: string, currentEnabled: boolean) => {
    try {
      await setIntegrationEnabled({ variables: { id, enabled: !currentEnabled } });
      await refetchInts();
    } catch (err: any) {
      flash('error', `Error: ${err.message}`);
    }
  };

  const handleDeleteNote = async (id: string) => {
    try {
      await deleteNote({ variables: { id } });
      await refetchNotes();
    } catch (err: any) {
      flash('error', `Error: ${err.message}`);
    }
  };

  return (
    <div className="space-y-6">
      {status && <Alert tone={status.tone}>{status.text}</Alert>}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Client list */}
        <div className={cn('space-y-3 lg:col-span-4', mobileDetail && 'hidden lg:block')}>
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-muted-foreground">Clients ({clients.length})</h2>
            {isAdmin && (
              <Button size="sm" variant="outline" onClick={() => setShowAddClient(true)}>
                <Plus className="size-4" />
                New client
              </Button>
            )}
          </div>

          {clientsLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : clients.length === 0 ? (
            <EmptyState
              title="No clients yet"
              description={
                isAdmin ? 'Add your first client to start tracking metrics.' : 'No clients are shared with you.'
              }
              action={
                isAdmin ? (
                  <Button size="sm" onClick={() => setShowAddClient(true)}>
                    <Plus className="size-4" />
                    New client
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="flex flex-col gap-2">
              {clients.map((c) => {
                const isSelected = c.id === activeClientId;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => selectClient(c.id)}
                    className={cn(
                      'flex items-center justify-between gap-3 rounded-xl border p-3 text-left transition-colors',
                      isSelected ? 'border-primary bg-muted' : 'border-border bg-card hover:bg-muted/50',
                    )}
                  >
                    <span className="min-w-0">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium">{c.name}</span>
                        <PlatformIcons clientId={c.id} />
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                        {c.reportingTimezone}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                      {c.id.slice(-6)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Detail */}
        <div className={cn('space-y-6 lg:col-span-8', !mobileDetail && 'hidden lg:block')}>
          {activeClient ? (
            <>
              <Button
                variant="ghost"
                size="sm"
                className="-ml-2 lg:hidden"
                onClick={() => setMobileDetail(false)}
              >
                <ChevronLeft className="size-4" />
                Back to clients
              </Button>

              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <CardTitle className="text-lg">{activeClient.name}</CardTitle>
                      <CardDescription>
                        {activeClient.reportingTimezone} ·{' '}
                        <span className="font-mono">{activeClient.id}</span>
                      </CardDescription>
                    </div>
                    {isAdmin && <Badge variant="secondary">Admin managed</Badge>}
                  </div>
                </CardHeader>
                {isAdmin && (
                  <CardContent>
                    <form
                      onSubmit={handleUpdateClient}
                      className="flex flex-col gap-3 sm:flex-row sm:items-end"
                    >
                      <div className="space-y-1.5 sm:w-72">
                        <Label htmlFor="client-tz">Reporting timezone</Label>
                        <Input
                          id="client-tz"
                          value={editTz !== '' ? editTz : activeClient.reportingTimezone}
                          onChange={(e) => setEditTz(e.target.value)}
                        />
                      </div>
                      <Button type="submit" variant="outline">
                        Save
                      </Button>
                    </form>
                  </CardContent>
                )}
              </Card>

              {/* Connected platforms */}
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <CardTitle>Connected platforms</CardTitle>
                      <CardDescription>
                        Shopify stores and Meta Ads accounts scoped to this client.
                      </CardDescription>
                    </div>
                    {isAdmin && (
                      <Button size="sm" variant="outline" onClick={() => setShowAddIntegration(true)}>
                        <Plus className="size-4" />
                        Connect platform
                      </Button>
                    )}
                  </div>
                </CardHeader>
                <CardContent>
                  {integrations.length === 0 ? (
                    <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                      No platforms connected yet.
                      {isAdmin && ' Use “Connect platform” to add Shopify or Meta Ads.'}
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {integrations.map((intg) => (
                        <div key={intg.id} className="space-y-3 rounded-lg border p-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex min-w-0 items-center gap-2">
                              <PlatformIcon platform={intg.platform} className="size-4 shrink-0" />
                              <div className="min-w-0">
                                <div className="text-sm font-medium capitalize">
                                  {intg.platform.replace('_', ' ')}
                                </div>
                                <div
                                  className="truncate font-mono text-xs text-muted-foreground"
                                  title={intg.sourceAccountId}
                                >
                                  {intg.sourceAccountId}
                                </div>
                              </div>
                            </div>
                            <Badge variant={intg.enabled ? 'success' : 'secondary'}>
                              {intg.enabled ? 'Active' : 'Disabled'}
                            </Badge>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                            <span className="text-xs text-muted-foreground">{intg.sourceTimezone}</span>
                            <div className="flex items-center gap-3">
                              {isAdmin && intg.platform === 'meta_ads' && intg.enabled && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  disabled={syncingId === intg.id}
                                  onClick={() => handleSyncMeta(intg.id)}
                                >
                                  {syncingId === intg.id ? 'Syncing…' : 'Sync last 7 days'}
                                </Button>
                              )}
                              {isAdmin && (
                                <div className="flex items-center gap-2">
                                  <span className="text-xs text-muted-foreground">Enabled</span>
                                  <Switch
                                    checked={intg.enabled}
                                    onCheckedChange={() => handleToggleIntegration(intg.id, intg.enabled)}
                                    label={intg.enabled ? 'Disable integration' : 'Enable integration'}
                                  />
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Notes */}
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <CardTitle>Notes</CardTitle>
                      <CardDescription>
                        Promotions and site tests that explain movement in this client&apos;s metrics.
                      </CardDescription>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => setNoteDialog({ note: null })}>
                      <Plus className="size-4" />
                      Add note
                    </Button>
                  </div>
                </CardHeader>
                <CardContent>
                  {notes.length === 0 ? (
                    <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                      No notes yet.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {notes.map((note) => (
                        <div key={note.id} className="rounded-lg border p-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge variant={NOTE_TYPE_VARIANT[note.type]}>
                                  {NOTE_TYPE_LABEL[note.type]}
                                </Badge>
                                <span className="text-sm font-medium">{note.title}</span>
                                {note.status && <Badge variant="outline">{note.status}</Badge>}
                              </div>
                              <p className="text-xs text-muted-foreground">
                                {new Date(note.startDate).toLocaleDateString()}
                                {note.endDate && ` – ${new Date(note.endDate).toLocaleDateString()}`}
                              </p>
                              <p className="text-sm text-muted-foreground">{note.body}</p>
                              {note.result && (
                                <p className="text-xs text-muted-foreground">Result: {note.result}</p>
                              )}
                              {note.url && (
                                <a
                                  href={note.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-block text-xs text-primary hover:underline"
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
                                onClick={() => setNoteDialog({ note })}
                              >
                                <Pencil className="size-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label="Delete note"
                                onClick={() => handleDeleteNote(note.id)}
                              >
                                <Trash2 className="size-4" />
                              </Button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </>
          ) : (
            <EmptyState title="Select a client" description="Choose a client account to see its details." />
          )}
        </div>
      </div>

      {/* Create client */}
      <Dialog open={showAddClient} onOpenChange={setShowAddClient}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New client account</DialogTitle>
            <DialogDescription>
              Add a brand to ChannelSync to track cross-platform marketing metrics.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateClient} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="client-name">Client name</Label>
              <Input
                id="client-name"
                placeholder="e.g. Acme Apparel Co"
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="client-new-tz">Reporting timezone</Label>
              <Select id="client-new-tz" value={clientTz} onChange={(e) => setClientTz(e.target.value)}>
                {TIMEZONES.map((tz) => (
                  <option key={tz.value} value={tz.value}>
                    {tz.label}
                  </option>
                ))}
              </Select>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setShowAddClient(false)}>
                Cancel
              </Button>
              <Button type="submit">Create client</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Connect platform */}
      <Dialog open={showAddIntegration} onOpenChange={setShowAddIntegration}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Connect platform</DialogTitle>
            <DialogDescription>
              Register an external data source for {activeClient?.name ?? 'this client'}.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateIntegration} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="int-platform">Platform</Label>
              <Select
                id="int-platform"
                value={intPlatform}
                onChange={(e) => setIntPlatform(e.target.value)}
              >
                <option value="shopify">Shopify store</option>
                <option value="meta_ads">Meta Ads (Facebook / Instagram)</option>
              </Select>
            </div>

            {intPlatform === 'meta_ads' ? (
              <div className="space-y-1.5">
                <Label htmlFor="int-meta">Meta ad account</Label>
                {metaError ? (
                  <p className="text-sm text-destructive">
                    {metaError.message.includes('not connected')
                      ? 'Meta is not connected yet. Add the agency token on the Meta Ads page first.'
                      : metaError.message}
                  </p>
                ) : (
                  <Select
                    id="int-meta"
                    value={metaAccountId}
                    onChange={(e) => setMetaAccountId(e.target.value)}
                    required
                  >
                    <option value="">{metaData ? 'Choose an ad account' : 'Loading ad accounts…'}</option>
                    {metaAccounts.map((account) => {
                      const takenElsewhere =
                        !!account.linkedClientId && account.linkedClientId !== activeClientId;
                      return (
                        <option key={account.id} value={account.id} disabled={takenElsewhere}>
                          {account.name} ({account.id}) · {account.currency}
                          {takenElsewhere ? ' · linked to another client' : account.linkedClientId ? ' · already linked' : ''}
                        </option>
                      );
                    })}
                  </Select>
                )}
                <p className="text-xs text-muted-foreground">
                  Timezone and currency come from Meta. Missing an account? The client has to share it
                  with the agency&apos;s Business portfolio.
                </p>
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="int-store">Store domain (.myshopify.com)</Label>
                  <Input
                    id="int-store"
                    placeholder="my-brand.myshopify.com"
                    value={intAccount}
                    onChange={(e) => setIntAccount(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="int-tz">Source timezone</Label>
                  <Input
                    id="int-tz"
                    value={intTimezone}
                    onChange={(e) => setIntTimezone(e.target.value)}
                    required
                  />
                </div>
              </>
            )}

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setShowAddIntegration(false)}>
                Cancel
              </Button>
              <Button type="submit">Save integration</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {noteDialog && activeClientId && (
        <NoteDialog
          clientId={activeClientId}
          note={noteDialog.note}
          onClose={() => setNoteDialog(null)}
          onSaved={() => {
            setNoteDialog(null);
            refetchNotes();
          }}
        />
      )}
    </div>
  );
}
