import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenDataRequests, type OpenDataRequest } from './OpenDataRequests';

const state = vi.hoisted(() => ({
  manages: true,
  presenting: false,
  requests: [] as import('./OpenDataRequests').OpenDataRequest[],
  error: undefined as Error | undefined,
  refetch: vi.fn(),
  options: undefined as { skip?: boolean; variables?: Record<string, unknown> } | undefined,
}));
vi.mock('@/context/OrganizationContext', () => ({ useOrganization: () => ({ manages: state.manages, organizationId: 'org-1' }) }));
vi.mock('@/context/DemoModeContext', () => ({ useDemoMode: () => ({ on: state.presenting }) }));
vi.mock('@apollo/client/react', () => ({
  useQuery: (_query: unknown, options: { skip?: boolean; variables?: Record<string, unknown> }) => {
    state.options = options;
    // Like Apollo, a skipped query keeps the data it last had.
    const offset = Number(options.variables?.offset ?? 0);
    const items = state.requests.slice(offset, offset + Number(options.variables?.limit ?? 50));
    return { data: state.error ? undefined : { openShopifyDataRequests: { total: state.requests.length, items } }, error: state.error, refetch: state.refetch };
  },
  useApolloClient: () => ({ query: vi.fn(), mutate: vi.fn() }),
}));

const request = (overrides: Partial<OpenDataRequest> = {}): OpenDataRequest => ({
  requestKey: 'int-1:9001', clientId: 'c1', clientName: 'Beta Apparel',
  receivedAt: '2026-11-01T00:00:00Z', dueAt: '2099-12-01T00:00:00Z', exportedAt: null, customerUnidentified: false, ...overrides,
});

describe('OpenDataRequests', () => {
  beforeEach(() => {
    state.manages = true;
    state.presenting = false;
    state.requests = [];
    state.error = undefined;
    state.refetch.mockReset();
  });

  it('shows a load error with a retry instead of an empty list', async () => {
    state.error = new Error('Network error');
    render(<OpenDataRequests />);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load open Shopify data requests.');
    screen.getByRole('button', { name: 'Try again' }).click();
    expect(state.refetch).toHaveBeenCalled();
  });

  it('lists every open request with its download and mark-sent actions', () => {
    state.requests = [request(), request({ requestKey: 'int-2:9002', clientName: 'Gamma', dueAt: '2020-01-01T00:00:00Z', customerUnidentified: true })];
    render(<OpenDataRequests />);
    expect(state.options?.variables).toEqual({ organizationId: 'org-1', offset: 0, limit: 50 });
    expect(screen.getByText('Beta Apparel')).toBeInTheDocument();
    expect(screen.getByText('Gamma')).toBeInTheDocument();
    expect(screen.getByText(/\(overdue\)/)).toBeInTheDocument();
    expect(screen.getByText(/verify the request with the store owner/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Download customer data/ })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /Mark as sent to store owner/ })).toHaveLength(2);
  });

  it('pages through more open requests than fit on one page', async () => {
    state.requests = Array.from({ length: 51 }, (_, i) => request({ requestKey: 'int-1:' + (9000 + i), clientName: 'Client ' + i }));
    render(<OpenDataRequests />);
    expect(screen.getByText('1–50 of 51 open requests')).toBeInTheDocument();
    expect(screen.queryByText('Client 50')).not.toBeInTheDocument();
    screen.getByRole('button', { name: 'Next' }).click();
    expect(await screen.findByText('Client 50')).toBeInTheDocument();
    expect(state.options?.variables).toMatchObject({ offset: 50, limit: 50 });
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
  });

  it('steps back a page when the last request of the last page is marked sent', async () => {
    state.requests = Array.from({ length: 51 }, (_, i) => request({ requestKey: 'int-1:' + (9000 + i), clientName: 'Client ' + i }));
    const { rerender } = render(<OpenDataRequests />);
    screen.getByRole('button', { name: 'Next' }).click();
    expect(await screen.findByText('Client 50')).toBeInTheDocument();
    // The refetch after marking it sent returns 50 open requests.
    state.requests = state.requests.slice(0, 50);
    rerender(<OpenDataRequests />);
    expect(await screen.findByText('Client 0')).toBeInTheDocument();
    expect(state.options?.variables).toMatchObject({ offset: 0 });
  });

  it('hides a loaded list when presentation mode turns on', () => {
    state.requests = [request()];
    const { container, rerender } = render(<OpenDataRequests />);
    expect(screen.getByText('Beta Apparel')).toBeInTheDocument();
    state.presenting = true;
    rerender(<OpenDataRequests />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows nothing to non-managers, in presentation mode, or with no open requests', () => {
    const { container, rerender } = render(<OpenDataRequests />);
    expect(container).toBeEmptyDOMElement();
    state.requests = [request()];
    state.manages = false;
    rerender(<OpenDataRequests />);
    expect(state.options?.skip).toBe(true);
    expect(container).toBeEmptyDOMElement();
    state.manages = true;
    state.presenting = true;
    rerender(<OpenDataRequests />);
    expect(container).toBeEmptyDOMElement();
  });
});
