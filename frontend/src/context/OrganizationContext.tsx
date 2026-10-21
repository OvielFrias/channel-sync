import { createContext, useContext, useState, type ReactNode } from 'react';
import { useQuery } from '@apollo/client/react';
import { GET_ORGANIZATIONS } from '@/lib/graphql';
import type { Organization } from '@/types';
import { useAuth } from './AuthContext';

export const ORGANIZATION_KEY = 'channelsync:organization';

interface OrganizationContextType {
  organizations: Organization[];
  /** The saved choice while the user still belongs to it, otherwise the first organization. */
  organization: Organization | null;
  /** Pass to every organization-scoped query; undefined lets a single-organization user omit it. */
  organizationId: string | undefined;
  /** True while the list loads; organization-scoped queries wait for it. */
  loading: boolean;
  /** OWNER or ADMIN of the selected organization. */
  manages: boolean;
  select: (id: string) => void;
}

const OrganizationContext = createContext<OrganizationContextType>({
  organizations: [], organization: null, organizationId: undefined, loading: false, manages: false, select: () => {},
});

/** One organization at a time: the header picker sets it and the views read from it. */
export function OrganizationProvider({ children }: { children: ReactNode }) {
  const { isLoggedIn } = useAuth();
  const { data, loading } = useQuery<{ organizations: Organization[] }>(GET_ORGANIZATIONS, { skip: !isLoggedIn });
  const [saved, setSaved] = useState(() => localStorage.getItem(ORGANIZATION_KEY));
  const organizations = data?.organizations ?? [];
  const organization = organizations.find((item) => item.id === saved) ?? organizations[0] ?? null;
  const select = (id: string) => {
    localStorage.setItem(ORGANIZATION_KEY, id);
    setSaved(id);
  };

  return (
    <OrganizationContext.Provider
      value={{
        organizations,
        organization,
        organizationId: organization?.id,
        loading,
        manages: organization?.myRole === 'OWNER' || organization?.myRole === 'ADMIN',
        select,
      }}
    >
      {children}
    </OrganizationContext.Provider>
  );
}

export function useOrganization() {
  return useContext(OrganizationContext);
}
