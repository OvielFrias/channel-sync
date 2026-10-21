import { useOrganization } from '@/context/OrganizationContext';
import { ROUTES } from '@/lib/routes';
import { navigate, useRoute } from '@/lib/router';
import { Select } from '@/components/ui/select';

/** Header switch between the user's organizations; hidden for members of only one. */
export function OrganizationPicker({ className }: { className?: string }) {
  const { organizations, organization, select } = useOrganization();
  const { segments } = useRoute();
  if (organizations.length < 2 || !organization) return null;

  return (
    <div className={className}>
      <Select
        aria-label="Organization"
        className="h-8"
        value={organization.id}
        onChange={(event) => {
          select(event.target.value);
          // A client page belongs to the previous organization.
          if (segments[0] === 'clients' && segments[1]) navigate(ROUTES.clients);
        }}
      >
        {organizations.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </Select>
    </div>
  );
}
