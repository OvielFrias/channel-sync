import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GET_CLIENT_EMAIL_INSIGHTS, GET_CLIENT_EMAIL_PERFORMANCE, GET_CLIENT_SHOPIFY_PRODUCTS, GET_EMAIL_ACTIVITY_CONTENT,
} from '@/lib/graphql';
import type { EmailActivityStats, EmailInsights, EmailPerformance, ShopifyProduct } from '@/types';
import { EmailTab } from './EmailTab';

const mockUseQuery = vi.fn();
const mockTag = vi.fn();

vi.mock('@/lib/router', () => ({ navigate: vi.fn() }));
vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: (query: unknown, options?: unknown) => mockUseQuery(query, options),
    useMutation: () => [mockTag, { loading: false }],
  };
});

function email(id: string, name: string | null, revenue: string, orders: string, extra: Partial<EmailActivityStats> = {}): EmailActivityStats {
  return {
    id, name, revenue, orders, recipients: null, clicks: null, activityId: null, sentAt: null, audiences: [], linkHandles: [],
    suggestedFormat: null, suggestedIntent: null, suggestedBy: null, suggestedProductIds: [], format: null, intent: null, productIds: [], reviewed: false,
    taggedVia: null, taggedBy: null, ...extra,
  };
}

const products: ShopifyProduct[] = [
  { id: 'gid://shopify/Product/1', title: 'Blue Mug', handle: 'blue-mug' },
  { id: 'gid://shopify/Product/2', title: 'Tea Set', handle: 'tea-set' },
];

function performance(overrides: Partial<EmailPerformance> = {}): EmailPerformance {
  return {
    integrationId: 'int-klaviyo',
    platform: 'klaviyo',
    accountName: 'Brand A Email',
    currency: 'USD',
    from: '2026-09-27',
    to: '2026-10-26',
    revenue: '1520.5',
    orders: '31',
    lastSyncedAt: '2026-10-27T02:01:00Z',
    campaigns: [
      email('C1', 'October Sale', '900', '18', {
        activityId: 'act-1', sentAt: '2026-10-02T15:00:00.000Z', audiences: ['VIP', 'Newsletter'], linkHandles: ['blue-mug'],
        suggestedFormat: 'designed', suggestedIntent: 'offer', recipients: '1000', clicks: '50',
      }),
      email('C2', null, '0', '0'),
    ],
    automations: [
      email('F1', 'Welcome', '500.5', '10', { activityId: 'act-2', format: 'plain-text', intent: 'story', reviewed: true, recipients: '400' }),
      email('F2', 'Abandoned Cart', '120', '3'),
    ],
    ...overrides,
  };
}

// What the server returns for performance(): only Welcome is approved (story, 500.5 over 400 recipients); the rest is untagged.
function insights(overrides: Partial<EmailInsights> = {}): EmailInsights {
  return {
    integrationId: 'int-klaviyo',
    groups: [
      { by: 'INTENT', rows: [{ key: 'Story', sends: 1, value: 1.25 }, { key: 'Untagged', sends: 3, value: 0.9 }] },
      { by: 'FORMAT', rows: [{ key: 'Plain text', sends: 1, value: 1.25 }, { key: 'Untagged', sends: 3, value: 0.9 }] },
    ],
    winningCombinations: [],
    untriedCombinations: [],
    ...overrides,
  };
}

let accounts: EmailPerformance[] = [];
let insightAccounts: EmailInsights[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  accounts = [performance()];
  insightAccounts = [insights()];
  mockUseQuery.mockImplementation((query: unknown) => {
    if (query === GET_CLIENT_EMAIL_PERFORMANCE) return { data: { clientEmailPerformance: accounts }, loading: false, error: undefined };
    if (query === GET_CLIENT_EMAIL_INSIGHTS) return { data: { clientEmailInsights: insightAccounts }, loading: false, error: undefined };
    if (query === GET_CLIENT_SHOPIFY_PRODUCTS) return { data: { clientShopifyProducts: products }, loading: false, error: undefined };
    if (query === GET_EMAIL_ACTIVITY_CONTENT) return { data: { emailActivityContent: '<p>20% off the blue mug</p>' }, loading: false, error: undefined };
    throw new Error('Unexpected query');
  });
});

describe('EmailTab', () => {
  it('shows window totals and campaign and automation tables in the order the server sorted them', () => {
    render(<EmailTab clientId="client-1" />);
    expect(mockUseQuery).toHaveBeenCalledWith(GET_CLIENT_EMAIL_PERFORMANCE, { variables: { clientId: 'client-1' } });
    expect(screen.getByRole('heading', { name: 'Klaviyo · Brand A Email' })).toBeInTheDocument();
    expect(screen.getByText('Email revenue')).toBeInTheDocument();
    expect(screen.getByText('$1,520.50')).toBeInTheDocument();
    expect(screen.getByText('31')).toBeInTheDocument();

    const [campaigns, automations] = screen.getAllByRole('table');
    const campaignRows = within(campaigns).getAllByRole('row').slice(1);
    expect(campaignRows.map((row) => row.textContent)).toEqual([
      'October SaleOct 2, 2026VIP, NewsletterBlue MugDesignedOffersuggested$900.0018$0.90', 'C2$0.000—',
    ]);
    expect(screen.getByRole('heading', { name: 'Automations (flows)' })).toBeInTheDocument();
    const automationRows = within(automations).getAllByRole('row').slice(1);
    expect(automationRows.map((row) => row.textContent)).toEqual(['WelcomePlain textStory$500.5010$1.251', 'Abandoned Cart$120.003—']);
  });

  it('shows each account, its own currency, and an unsynced account without numbers', () => {
    accounts = [
      performance({ integrationId: 'int-omni', platform: 'omnisend', accountName: 'Omni Brand', currency: 'EUR',
        revenue: '12.34', orders: '1', campaigns: [], automations: [email('oa1', 'Welcome series', '12.34', '1')] }),
      performance({ integrationId: 'int-new', accountName: 'New Brand', revenue: null, orders: null, lastSyncedAt: null, campaigns: [], automations: [] }),
    ];
    render(<EmailTab clientId="client-1" />);
    expect(screen.getByRole('heading', { name: 'Omnisend · Omni Brand' })).toBeInTheDocument();
    expect(screen.getAllByText('€12.34').length).toBe(2);
    expect(screen.getByText('No email campaigns in this window.')).toBeInTheDocument();
    expect(screen.getByText(/counts each order on the day its email was sent/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Klaviyo · New Brand' })).toBeInTheDocument();
    expect(screen.getByText(/Not synced yet/)).toBeInTheDocument();
  });

  it('shows the email next to its suggested tags and approves them', async () => {
    mockTag.mockResolvedValue({ data: { tagEmailActivity: true } });
    render(<EmailTab clientId="client-1" />);
    // The email's name opens it in a modal; the Tags column only shows the tags.
    await userEvent.click(screen.getByRole('button', { name: 'October Sale' }));
    expect(screen.getByRole('dialog', { name: 'October Sale' })).toBeInTheDocument();
    expect(mockUseQuery).toHaveBeenCalledWith(GET_EMAIL_ACTIVITY_CONTENT, { variables: { activityId: 'act-1' } });
    const preview = screen.getByTitle('Email: October Sale');
    expect(preview).toHaveAttribute('srcdoc', '<p>20% off the blue mug</p>');
    // An empty sandbox: nothing in the email can run scripts or reach the app.
    expect(preview).toHaveAttribute('sandbox', '');
    expect(screen.getByLabelText('Blue Mug')).toBeChecked();
    expect(screen.getByLabelText('Tea Set')).not.toBeChecked();
    await userEvent.selectOptions(screen.getByLabelText('Intent'), 'launch');
    await userEvent.click(screen.getByLabelText('Tea Set'));
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(mockTag).toHaveBeenCalledWith({ variables: { activityId: 'act-1', input: {
      format: 'designed', intent: 'launch', productIds: ['gid://shopify/Product/1', 'gid://shopify/Product/2'],
    } } });
  });

  it('marks Claude\'s suggestions and pre-fills Claude\'s products instead of the linked ones', async () => {
    mockTag.mockResolvedValue({ data: { tagEmailActivity: true } });
    accounts = [performance({ campaigns: [email('C1', 'October Sale', '900', '18', {
      activityId: 'act-1', linkHandles: ['blue-mug'], suggestedBy: 'claude', suggestedFormat: 'plain-text', suggestedIntent: 'story',
      suggestedProductIds: ['gid://shopify/Product/2'],
    })] })];
    render(<EmailTab clientId="client-1" />);
    const [campaigns] = screen.getAllByRole('table');
    expect(within(campaigns).getAllByRole('row')[1].textContent).toContain('Tea SetPlain textStorySuggested by Claude');
    await userEvent.click(screen.getByRole('button', { name: 'October Sale' }));
    expect(within(screen.getByRole('dialog', { name: 'October Sale' })).getByText(/^Suggested by Claude\./)).toBeInTheDocument();
    expect(screen.getByLabelText('Tea Set')).toBeChecked();
    expect(screen.getByLabelText('Blue Mug')).not.toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(mockTag).toHaveBeenCalledWith({ variables: { activityId: 'act-1', input: {
      format: 'plain-text', intent: 'story', productIds: ['gid://shopify/Product/2'],
    } } });
  });

  it('says who approved an email and whether through Claude; a person\'s later edit shows the person', async () => {
    const approved = (extra: Partial<EmailActivityStats>) => [performance({ campaigns: [], automations: [email('F1', 'Welcome', '500.5', '10', {
      activityId: 'act-2', format: 'plain-text', intent: 'story', reviewed: true, ...extra,
    })] })];
    const description = async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Welcome' }));
      return within(screen.getByRole('dialog', { name: 'Welcome' })).getByText(/Change this email's tags\./).textContent;
    };

    accounts = approved({ taggedVia: 'claude', taggedBy: 'owner@example.test' });
    const { unmount } = render(<EmailTab clientId="client-1" />);
    expect(await description()).toBe('Approved by Claude (on behalf of owner@example.test). Change this email\'s tags.');
    unmount();

    accounts = approved({ taggedVia: 'app', taggedBy: 'owner@example.test' });
    const second = render(<EmailTab clientId="client-1" />);
    expect(await description()).toBe('Approved by owner@example.test. Change this email\'s tags.');
    second.unmount();

    // A Claude suggestion that nobody has approved yet is still only a suggestion.
    accounts = [performance({ campaigns: [], automations: [email('F1', 'Welcome', '500.5', '10', {
      activityId: 'act-2', suggestedBy: 'claude', suggestedFormat: 'designed', taggedVia: 'claude', taggedBy: 'owner@example.test',
    })] })];
    render(<EmailTab clientId="client-1" />);
    await userEvent.click(screen.getByRole('button', { name: 'Welcome' }));
    expect(within(screen.getByRole('dialog', { name: 'Welcome' })).queryByText(/Approved by/)).not.toBeInTheDocument();
  });

  it('groups emails in the insights by approved tags only', async () => {
    render(<EmailTab clientId="client-1" />);
    // Only Welcome is approved, so it is the one story email; October Sale's guesses do not count yet.
    const insights = screen.getByRole('heading', { name: 'Insights' }).closest('section')!;
    expect(within(insights).getByText('Story')).toBeInTheDocument();
    expect(within(insights).getByText('$1.25')).toBeInTheDocument();
    expect(within(insights).getByText('Untagged')).toBeInTheDocument();
    expect(mockUseQuery).toHaveBeenCalledWith(GET_CLIENT_EMAIL_INSIGHTS,
      { variables: { clientId: 'client-1', metric: 'REVENUE_PER_RECIPIENT' } });
  });

  it('asks the server again for the chosen metric, and shows the chosen grouping, winners and ideas', async () => {
    insightAccounts = [insights({
      winningCombinations: [{ key: 'Plain text · Story · Tea Set', sends: 2, value: 0.04 }],
      untriedCombinations: [{ key: 'Story · Blue Mug', firstSends: 1, secondSends: 2 }],
    })];
    render(<EmailTab clientId="client-1" />);
    const section = screen.getByRole('heading', { name: 'Insights' }).closest('section')!;
    expect(within(section).getByText('Plain text · Story · Tea Set')).toBeInTheDocument();
    expect(within(section).getByText('Story · Blue Mug')).toBeInTheDocument();
    await userEvent.selectOptions(within(section).getByLabelText('Group by'), 'FORMAT');
    expect(within(section).getByText('Plain text')).toBeInTheDocument();
    await userEvent.selectOptions(within(section).getByLabelText('Metric'), 'CLICK_RATE');
    expect(mockUseQuery).toHaveBeenCalledWith(GET_CLIENT_EMAIL_INSIGHTS, { variables: { clientId: 'client-1', metric: 'CLICK_RATE' } });
  });

  it('shows an empty value as a dash and the empty-state notes when the server has nothing to suggest', () => {
    insightAccounts = [insights({ groups: [{ by: 'INTENT', rows: [{ key: 'Untagged', sends: 4, value: null }] }] })];
    render(<EmailTab clientId="client-1" />);
    const section = screen.getByRole('heading', { name: 'Insights' }).closest('section')!;
    expect(within(section).getByText('—')).toBeInTheDocument();
    expect(within(section).getByText(/A combination needs two sends to show/)).toBeInTheDocument();
    expect(within(section).getByText(/Ideas pair the strongest intents/)).toBeInTheDocument();
  });

  it('shows a load error', () => {
    mockUseQuery.mockReturnValue({ data: undefined, loading: false, error: new Error('Network down') });
    render(<EmailTab clientId="client-1" />);
    expect(screen.getByText(/Could not load email performance: Network down/)).toBeInTheDocument();
  });

  it('says no account is connected when the server returns none', () => {
    accounts = [];
    render(<EmailTab clientId="client-1" />);
    expect(screen.getByText(/No Klaviyo or Omnisend account is connected to this client/)).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  describe('sorting and filtering', () => {
    // Four campaigns: one approved, one Claude suggestion, one rules guess, one with nothing to sort on.
    const campaigns = () => [
      email('A', 'Spring Story', '100', '2', { sentAt: '2026-04-01T15:00:00.000Z', recipients: '1000',
        format: 'plain-text', intent: 'story', productIds: ['gid://shopify/Product/2'], reviewed: true }),
      email('B', 'big Sale', '300', '9', { sentAt: '2026-06-01T15:00:00.000Z', recipients: '10000',
        suggestedBy: 'claude', suggestedFormat: 'designed', suggestedIntent: 'offer', suggestedProductIds: ['gid://shopify/Product/1'] }),
      email('C', 'Care Guide', '50', '1', { sentAt: '2026-05-01T15:00:00.000Z', recipients: '100',
        suggestedBy: 'rules', suggestedFormat: 'plain-text', suggestedIntent: 'educational', linkHandles: ['blue-mug'] }),
      email('D', null, '0', '0'),
    ];
    const names = () => within(screen.getAllByRole('table')[0]).getAllByRole('row').slice(1)
      .map((row) => row.querySelector('td')?.textContent);

    beforeEach(() => { accounts = [performance({ campaigns: campaigns(), automations: [] })]; });

    it('sorts by revenue first, then by the column clicked, toggling direction, with empty values last', async () => {
      render(<EmailTab clientId="client-1" />);
      expect(names()).toEqual(['big Sale', 'Spring Story', 'Care Guide', 'D']);
      const sortBy = (label: string) => userEvent.click(within(screen.getAllByRole('table')[0]).getByRole('button', { name: label }));
      await sortBy('Name');
      expect(names()).toEqual(['big Sale', 'Care Guide', 'Spring Story', 'D']);
      await sortBy('Name');
      expect(names()).toEqual(['Spring Story', 'Care Guide', 'big Sale', 'D']);
      await sortBy('Sent');
      expect(names()).toEqual(['big Sale', 'Care Guide', 'Spring Story', 'D']);
      // Revenue per recipient: 0.5, 0.1, 0.03; D has no recipients.
      await sortBy('Rev / recipient');
      expect(names()).toEqual(['Care Guide', 'Spring Story', 'big Sale', 'D']);
      expect(within(screen.getAllByRole('table')[0]).getByRole('columnheader', { name: /Rev \/ recipient/ }))
        .toHaveAttribute('aria-sort', 'descending');
      await sortBy('Rev / recipient');
      expect(names()).toEqual(['big Sale', 'Spring Story', 'Care Guide', 'D']);
    });

    it('filters by name, review status, format, intent and product, and clears', async () => {
      render(<EmailTab clientId="client-1" />);
      const user = userEvent.setup();
      await user.type(screen.getAllByLabelText('Search emails')[0], 'SALE');
      expect(names()).toEqual(['big Sale']);
      expect(screen.getByText('1 of 4 emails')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Clear filters' }));
      expect(names()).toHaveLength(4);
      expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();

      const filter = (label: string, value: string) => user.selectOptions(screen.getAllByLabelText(label)[0], value);
      await filter('Filter by review status', 'claude');
      expect(names()).toEqual(['big Sale']);
      await filter('Filter by review status', 'needs-review');
      expect(names()).toEqual(['big Sale', 'Care Guide', 'D']);
      await filter('Filter by review status', 'approved');
      expect(names()).toEqual(['Spring Story']);
      await filter('Filter by review status', 'all');

      // Tag filters use approved tags, or the suggestions (and linked products) before review.
      await filter('Filter by format', 'plain-text');
      expect(names()).toEqual(['Spring Story', 'Care Guide']);
      await filter('Filter by intent', 'educational');
      expect(names()).toEqual(['Care Guide']);
      await filter('Filter by format', 'any');
      await filter('Filter by intent', 'none');
      expect(names()).toEqual(['D']);
      await filter('Filter by intent', 'any');
      await filter('Filter by product', 'gid://shopify/Product/1');
      expect(names()).toEqual(['big Sale', 'Care Guide']);
      await filter('Filter by product', 'none');
      expect(names()).toEqual(['D']);
      await user.type(screen.getAllByLabelText('Search emails')[0], 'nothing like this');
      expect(screen.getByText('No emails match these filters.')).toBeInTheDocument();
    });

    it('offers only products that are tagged or suggested on the table\'s emails', () => {
      accounts = [performance({ campaigns: [campaigns()[0]], automations: [] })];
      render(<EmailTab clientId="client-1" />);
      const options = within(screen.getAllByLabelText('Filter by product')[0]).getAllByRole('option').map((o) => o.textContent);
      expect(options).toEqual(['Any product', 'Tea Set', 'No product']);
    });
  });
});
