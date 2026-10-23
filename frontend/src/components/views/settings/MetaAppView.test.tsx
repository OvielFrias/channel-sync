import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '@/types';
import { MetaAppView } from './MetaAppView';

const mockUseQuery = vi.fn();

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: () => mockUseQuery(),
    useMutation: () => [vi.fn(), { loading: false }],
  };
});

function resolved(settings: AppSettings) {
  return { data: { appSettings: settings }, loading: false, error: undefined };
}

describe('MetaAppView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState({}, '', '/settings/meta');
  });

  it('says the app is configured and links to the agency Meta connection', () => {
    mockUseQuery.mockReturnValue(
      resolved({
        metaAppId: '1234567890',
        hasMetaAppSecret: true,
        metaRedirectUri: 'https://api.example.com/meta/callback',
      }),
    );

    render(<MetaAppView />);

    expect(screen.getByText('Configured')).toBeInTheDocument();
    expect(screen.getByText(/App ID 1234567890/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /next: connect the agency meta account/i })).toHaveAttribute(
      'href',
      '/settings/connections',
    );
    expect(screen.getByText('https://api.example.com/meta/callback')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy redirect uri/i })).toBeInTheDocument();
  });

  it('explains that Connect with Facebook cannot work until credentials are saved', () => {
    mockUseQuery.mockReturnValue(
      resolved({ metaAppId: null, hasMetaAppSecret: false, metaRedirectUri: null }),
    );

    render(<MetaAppView />);

    expect(screen.getByText('Not configured')).toBeInTheDocument();
    expect(screen.getByText(/app id and app secret below/i)).toBeInTheDocument();
    expect(screen.getByText(/connect with facebook won't work until this is saved/i)).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /next: connect the agency meta account/i }),
    ).not.toBeInTheDocument();
  });

  it('names the one credential that is still missing', () => {
    mockUseQuery.mockReturnValue(
      resolved({ metaAppId: '1234567890', hasMetaAppSecret: false, metaRedirectUri: null }),
    );

    render(<MetaAppView />);

    expect(screen.getByText('Not configured')).toBeInTheDocument();
    expect(screen.getByText(/add the app secret below/i)).toBeInTheDocument();
  });
});
