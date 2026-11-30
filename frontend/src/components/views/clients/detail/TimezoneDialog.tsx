import { useState, type FormEvent } from 'react';
import { useMutation } from '@apollo/client/react';
import { UPDATE_CLIENT } from '@/lib/graphql';
import type { Client } from '@/types';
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

export function TimezoneDialog({
  client,
  onClose,
  onSaved,
}: {
  client: Client;
  onClose: () => void;
  onSaved: (message?: string) => void;
}) {
  const [timezone, setTimezone] = useState(client.reportingTimezone);
  const [error, setError] = useState<string | null>(null);
  const [updateClient, { loading: saving }] = useMutation(UPDATE_CLIENT);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = timezone.trim();
    if (!trimmed) {
      setError('Timezone cannot be empty.');
      return;
    }
    setError(null);
    try {
      await updateClient({
        variables: {
          id: client.id,
          name: client.name,
          reportingTimezone: trimmed,
        },
      });
      onSaved('Reporting timezone updated.');
      onClose();
    } catch (err: any) {
      setError(err.message ?? 'Failed to update timezone.');
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reporting timezone</DialogTitle>
          <DialogDescription>
            Change the default reporting timezone for {client.name}.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

          <div className="space-y-1.5">
            <Label htmlFor="client-timezone-input">Timezone</Label>
            <Input
              id="client-timezone-input"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              placeholder="e.g. America/Denver or UTC"
              required
            />
            <p className="text-xs text-muted-foreground">
              Reports use this timezone to determine when each day starts and ends.
            </p>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
