import { useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { Copy } from 'lucide-react';
import { useOrganization } from '@/context/OrganizationContext';
import {
  CREATE_ORGANIZATION_INVITE,
  GET_ORGANIZATIONS,
  GET_ORGANIZATION_INVITES,
  GET_ORGANIZATION_MEMBERS,
  REMOVE_ORGANIZATION_MEMBER,
  REVOKE_ORGANIZATION_INVITE,
  SET_ORGANIZATION_MEMBER,
} from '@/lib/graphql';
import { ROUTES } from '@/lib/routes';
import type { OrganizationInvite, OrganizationMember, OrganizationRole } from '@/types';
import { ConfirmRemoveDialog } from '@/components/ConfirmRemoveDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Section } from '@/components/ui/section';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

const ROLES: OrganizationRole[] = ['OWNER', 'ADMIN', 'ANALYST'];
const ROLE_LABEL: Record<OrganizationRole, string> = { OWNER: 'Owner', ADMIN: 'Admin', ANALYST: 'Analyst' };

function inviteLink(token: string): string {
  return `${window.location.origin}${ROUTES.invite}#${token}`;
}

/** Settings → Members: the selected organization's members and pending invites. */
export function MembersView() {
  const { organization, organizationId, manages } = useOrganization();
  // Only an OWNER may grant OWNER, so ADMINs are not offered it.
  const roles = organization?.myRole === 'OWNER' ? ROLES : ROLES.filter((role) => role !== 'OWNER');
  const variables = { organizationId };
  const members = useQuery<{ organizationMembers: OrganizationMember[] }>(GET_ORGANIZATION_MEMBERS, { variables, skip: !manages });
  const invites = useQuery<{ organizationInvites: OrganizationInvite[] }>(GET_ORGANIZATION_INVITES, { variables, skip: !manages });
  const memberRows = members.data?.organizationMembers ?? [];
  const inviteRows = invites.data?.organizationInvites ?? [];
  const [createInvite, { loading: inviting }] = useMutation<{ createOrganizationInvite: { token: string } }>(
    CREATE_ORGANIZATION_INVITE, { refetchQueries: [GET_ORGANIZATION_INVITES] },
  );
  const [revokeInvite] = useMutation(REVOKE_ORGANIZATION_INVITE, { refetchQueries: [GET_ORGANIZATION_INVITES] });
  const [setMember] = useMutation(SET_ORGANIZATION_MEMBER, { refetchQueries: [GET_ORGANIZATION_MEMBERS] });
  const [removeMember] = useMutation(REMOVE_ORGANIZATION_MEMBER, { refetchQueries: [GET_ORGANIZATION_MEMBERS, GET_ORGANIZATIONS] });

  const [email, setEmail] = useState('');
  const [role, setRole] = useState<OrganizationRole>('ANALYST');
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<OrganizationMember | null>(null);

  const run = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    }
  };

  const invite = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const result = await createInvite({ variables: { organizationId, email: email.trim(), role } });
      const token = result.data?.createOrganizationInvite.token;
      if (!token) return;
      setLink(inviteLink(token));
      setCopied(false);
      setEmail('');
    });
  };

  const copy = (value: string) =>
    run(async () => {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    });

  return (
    <>
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight lg:text-[1.75rem] lg:leading-9">Members</h1>
        <p className="text-xs text-muted-foreground sm:text-sm">
          {organization ? `People who can open ${organization.name}.` : 'You are not a member of an organization yet.'}
        </p>
      </div>

      {organization && !manages && (
        <p className="text-sm text-muted-foreground">Only owners and admins can view and manage members.</p>
      )}

      {manages && (
        <>
          {error && (
            <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
              {error}
            </p>
          )}

          <Section title="Invite a teammate" description="Share the seven-day invitation link with the person you’re inviting.">
            <form onSubmit={invite} className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="flex-1 space-y-1.5">
                <Label htmlFor="invite-email">Email address</Label>
                <Input id="invite-email" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
              </div>
              <div className="space-y-1.5 sm:w-40">
                <Label htmlFor="invite-role">Role</Label>
                <Select id="invite-role" value={role} onChange={(event) => setRole(event.target.value as OrganizationRole)}>
                  {roles.map((item) => <option key={item} value={item}>{ROLE_LABEL[item]}</option>)}
                </Select>
              </div>
              <Button type="submit" size="sm" disabled={inviting}>{inviting ? 'Creating link…' : 'Create invite link'}</Button>
            </form>
            {link && (
              <div className="mt-3 flex flex-wrap items-center gap-2 sm:flex-nowrap">
                <Input readOnly aria-label="Invite link" value={link} onFocus={(event) => event.target.select()} />
                <Button type="button" variant="outline" size="sm" onClick={() => void copy(link)}>
                  <Copy className="size-4" />
                  {copied ? 'Copied' : 'Copy'}
                </Button>
              </div>
            )}
          </Section>

          <Section title="Members">
            {members.loading && !members.data ? (
              <Skeleton className="h-12 w-full" />
            ) : members.error ? (
              <p role="alert" className="text-sm text-destructive">Members could not be loaded.</p>
            ) : memberRows.length === 0 ? (
              <p className="py-2 text-sm text-muted-foreground">No members yet.</p>
            ) : (
              <ul className="divide-y">
                {memberRows.map((member) => (
                  <li key={member.userId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                    <span className="min-w-0 basis-full text-sm [overflow-wrap:anywhere] sm:flex-1">{member.email}</span>
                    {roles.includes(member.role) ? (
                      <Select
                        aria-label={`Role for ${member.email}`}
                        className="h-8 w-32"
                        value={member.role}
                        onChange={(event) =>
                          void run(() => setMember({ variables: { organizationId, email: member.email, role: event.target.value } }))
                        }
                      >
                        {roles.map((item) => <option key={item} value={item}>{ROLE_LABEL[item]}</option>)}
                      </Select>
                    ) : (
                      <span className="min-w-0 text-sm text-muted-foreground">{ROLE_LABEL[member.role]}</span>
                    )}
                    {roles.includes(member.role) && (
                      <Button variant="ghost" size="sm" onClick={() => setRemoving(member)}>Remove</Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Pending invites">
            {invites.loading && !invites.data ? (
              <Skeleton className="h-12 w-full" />
            ) : invites.error ? (
              <p role="alert" className="text-sm text-destructive">Pending invites could not be loaded.</p>
            ) : inviteRows.length === 0 ? (
              <p className="py-2 text-sm text-muted-foreground">No pending invites.</p>
            ) : (
              <ul className="divide-y">
                {inviteRows.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                    <span className="min-w-0 basis-full text-sm [overflow-wrap:anywhere] sm:flex-1">{item.email}</span>
                    <span className="text-sm text-muted-foreground">{ROLE_LABEL[item.role]}</span>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      Expires {new Date(item.expiresAt).toLocaleDateString()}
                    </span>
                    <Button variant="ghost" size="sm" onClick={() => void run(() => revokeInvite({ variables: { id: item.id } }))}>
                      Revoke
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          {removing && (
            <ConfirmRemoveDialog
              title={`Remove ${removing.email}?`}
              notes={[`They lose access to ${organization!.name} and its clients.`]}
              confirmLabel="Remove member"
              onConfirm={async () => {
                await removeMember({ variables: { organizationId, userId: removing.userId } });
                setRemoving(null);
              }}
              onClose={() => setRemoving(null)}
            />
          )}
        </>
      )}
    </>
  );
}
