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
    id, name, revenue, orders, recipients: null, opens: null, clicks: null, activityId: null, sentAt: null, audiences: [], linkHandles: [],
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
    windowFrom: '2026-09-27',
    windowTo: '2026-10-26',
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
    from: '2025-10-27',
    to: '2026-10-26',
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
    // The last two cells are the open and click rates added with the email tab upgrades; no opens are stored here yet.
    expect(campaignRows.map((row) => row.textContent)).toEqual([
      'October SaleOct 2, 2026VIP, NewsletterBlue MugDesignedOffersuggested$900.0018$0.90—5.0%', 'C2$0.000———',
    ]);
    expect(screen.getByRole('heading', { name: 'Automations (flows)' })).toBeInTheDocument();
    const automationRows = within(automations).getAllByRole('row').slice(1);
    expect(automationRows.map((row) => row.textContent)).toEqual(['WelcomePlain textStory$500.5010$1.251——', 'Abandoned Cart$120.003———']);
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
    expect(screen.getByText('Waiting for the first sync')).toBeInTheDocument();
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
    // The products are in a dropdown that names how many are picked.
    await userEvent.click(screen.getByRole('button', { name: 'Products 1 product selected' }));
    expect(screen.getByLabelText('Blue Mug')).toBeChecked();
    expect(screen.getByLabelText('Tea Set')).not.toBeChecked();
    await userEvent.click(screen.getByLabelText('Tea Set'));
    await userEvent.keyboard('{Escape}');
    await userEvent.selectOptions(screen.getByLabelText('Intent'), 'launch');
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
    await userEvent.click(screen.getByRole('button', { name: 'Products 1 product selected' }));
    expect(screen.getByLabelText('Tea Set')).toBeChecked();
    expect(screen.getByLabelText('Blue Mug')).not.toBeChecked();
    await userEvent.keyboard('{Escape}');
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
    expect(screen.getByText('No Klaviyo or Omnisend account connected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Manage connections' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('puts the insights above the campaign and automation tables', () => {
    render(<EmailTab clientId="client-1" />);
    const insights = screen.getByRole('heading', { name: 'Insights' }).closest('section')!;
    for (const table of screen.getAllByRole('table')) {
      expect(insights.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    // The insights always cover the synced window.
    expect(within(insights).getByText(/Covers the synced window, Oct 27, 2025 – Oct 26, 2026\./)).toBeInTheDocument();
  });

  it('asks for the page\'s range, shows it in the heading, and labels what the range does not cover', () => {
    accounts = [performance({ from: '2026-10-01', to: '2026-10-07', windowFrom: '2025-10-27', windowTo: '2026-10-26' })];
    render(<EmailTab clientId="client-1" from="2026-10-01" to="2026-10-07" />);
    expect(mockUseQuery).toHaveBeenCalledWith(GET_CLIENT_EMAIL_PERFORMANCE,
      { variables: { clientId: 'client-1', from: '2026-10-01', to: '2026-10-07' } });
    expect(screen.getByText('Selected range Oct 1, 2026 – Oct 7, 2026, account timezone')).toBeInTheDocument();
    const section = (name: string) => screen.getByRole('heading', { name }).closest('section')!;
    expect(within(section('Campaigns')).getByText(/^Campaigns sent in the selected range\. Each row is the campaign's total since it was sent/))
      .toBeInTheDocument();
    expect(within(section('Automations (flows)')).getByText(/^Totals for the synced window, Oct 27, 2025 – Oct 26, 2026\. Automations have no send date/))
      .toBeInTheDocument();
  });

  it('shows open and click rates over recipients, sorts on them, and shows a dash when a count was not reported', async () => {
    accounts = [performance({ campaigns: [
      email('A', 'Opened a lot', '10', '1', { recipients: '100', opens: '60', clicks: '2' }),
      email('B', 'Clicked a lot', '20', '1', { recipients: '200', opens: '40', clicks: '30' }),
      email('C', 'No opens yet', '30', '1', { recipients: '50', clicks: '1' }),
    ], automations: [] })];
    render(<EmailTab clientId="client-1" />);
    const table = screen.getAllByRole('table')[0];
    const cells = () => within(table).getAllByRole('row').slice(1).map((row) => {
      const cell = row.querySelectorAll('td');
      return [cell[0].textContent, cell[7].textContent, cell[8].textContent];
    });
    await userEvent.click(within(table).getByRole('button', { name: 'Open rate' }));
    expect(cells()).toEqual([['Opened a lot', '60.0%', '2.0%'], ['Clicked a lot', '20.0%', '15.0%'], ['No opens yet', '—', '2.0%']]);
    await userEvent.click(within(table).getByRole('button', { name: 'Click rate' }));
    expect(cells().map(([name]) => name)).toEqual(['Clicked a lot', 'Opened a lot', 'No opens yet']);
  });

  describe('pagination', () => {
    const many = (count: number) => Array.from({ length: count }, (_, i) =>
      email(`E${i}`, `Email ${String(i + 1).padStart(2, '0')}`, String(1000 - i), '1'));
    const names = (table: HTMLElement) => within(table).getAllByRole('row').slice(1).map((row) => row.querySelector('td')?.textContent);

    it('shows 10 rows a page, pages each table on its own, and changes the page size', async () => {
      accounts = [performance({ campaigns: many(57), automations: many(12) })];
      render(<EmailTab clientId="client-1" />);
      const [campaigns, automations] = screen.getAllByRole('table');
      expect(names(campaigns)).toHaveLength(10);
      expect(names(campaigns)[0]).toBe('Email 01');
      expect(screen.getByText('1–10 of 57')).toBeInTheDocument();
      expect(screen.getByText('1–10 of 12')).toBeInTheDocument();
      const campaignSection = screen.getByRole('heading', { name: 'Campaigns' }).closest('section')!;
      expect(within(campaignSection).getByRole('button', { name: 'Previous' })).toBeDisabled();

      await userEvent.click(within(campaignSection).getByRole('button', { name: 'Next' }));
      expect(screen.getByText('11–20 of 57')).toBeInTheDocument();
      expect(names(campaigns)[0]).toBe('Email 11');
      // The automations table stays on its first page.
      expect(screen.getByText('1–10 of 12')).toBeInTheDocument();
      expect(names(automations)[0]).toBe('Email 01');

      await userEvent.selectOptions(within(campaignSection).getByLabelText('Rows per page'), '25');
      expect(screen.getByText('1–25 of 57')).toBeInTheDocument();
      expect(names(campaigns)).toHaveLength(25);
      await userEvent.click(within(campaignSection).getByRole('button', { name: 'Next' }));
      await userEvent.click(within(campaignSection).getByRole('button', { name: 'Next' }));
      expect(screen.getByText('51–57 of 57')).toBeInTheDocument();
      expect(names(campaigns)).toHaveLength(7);
      expect(within(campaignSection).getByRole('button', { name: 'Next' })).toBeDisabled();
    });

    it('goes back to the first page when the filters, search, sort or page size change', async () => {
      accounts = [performance({ campaigns: many(57), automations: [] })];
      render(<EmailTab clientId="client-1" />);
      const section = screen.getByRole('heading', { name: 'Campaigns' }).closest('section')!;
      const table = within(section).getByRole('table');
      const next = () => userEvent.click(within(section).getByRole('button', { name: 'Next' }));

      await next();
      await userEvent.type(within(section).getByLabelText('Search emails'), 'Email');
      expect(screen.getByText('1–10 of 57')).toBeInTheDocument();
      await next();
      await userEvent.selectOptions(within(section).getByLabelText('Filter by review status'), 'needs-review');
      expect(screen.getByText('1–10 of 57')).toBeInTheDocument();
      await next();
      await userEvent.click(within(section).getByRole('button', { name: 'Name' }));
      expect(screen.getByText('1–10 of 57')).toBeInTheDocument();
      expect(names(table)[0]).toBe('Email 01');
      await next();
      await userEvent.selectOptions(within(section).getByLabelText('Rows per page'), '50');
      expect(screen.getByText('1–50 of 57')).toBeInTheDocument();
      // A search that leaves fewer rows shows them all on page one.
      await userEvent.clear(within(section).getByLabelText('Search emails'));
      await userEvent.type(within(section).getByLabelText('Search emails'), 'Email 5');
      expect(screen.getByText('1–8 of 8')).toBeInTheDocument();
    });
  });

  describe('tag editor', () => {
    const openEditor = async (name: string) => {
      await userEvent.click(screen.getByRole('button', { name }));
      return screen.getByRole('dialog', { name });
    };

    it('labels the format and intent fields and picks products from a searchable dropdown', async () => {
      render(<EmailTab clientId="client-1" />);
      const dialog = await openEditor('October Sale');
      expect(within(dialog).getByText('Format', { selector: 'label' })).toBeInTheDocument();
      expect(within(dialog).getByText('Intent', { selector: 'label' })).toBeInTheDocument();
      expect(within(dialog).getByLabelText('Format')).toHaveValue('designed');
      // Closed until clicked.
      expect(screen.queryByLabelText('Search products')).not.toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Products 1 product selected' }));
      await userEvent.type(screen.getByLabelText('Search products'), 'tea');
      expect(screen.queryByLabelText('Blue Mug')).not.toBeInTheDocument();
      await userEvent.click(screen.getByLabelText('Tea Set'));
      await userEvent.clear(screen.getByLabelText('Search products'));
      await userEvent.type(screen.getByLabelText('Search products'), 'nothing');
      expect(screen.getByText('No products match.')).toBeInTheDocument();
      // The dropdown is modal: Escape closes it and leaves the dialog open.
      await userEvent.keyboard('{Escape}');
      expect(screen.queryByLabelText('Search products')).not.toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Products 2 products selected' })).toBeInTheDocument();
      expect(within(within(dialog).getByRole('region', { name: 'Current tags' })).getByText('Tea Set')).toBeInTheDocument();
      // Opening it again starts with an empty search.
      await userEvent.click(within(dialog).getByRole('button', { name: 'Products 2 products selected' }));
      expect(screen.getByLabelText('Search products')).toHaveValue('');
      expect(screen.getByLabelText('Blue Mug')).toBeChecked();
      expect(screen.getByLabelText('Tea Set')).toBeChecked();
    });

    it('previews the current tags with unsaved edits, and removes a product from its chip', async () => {
      mockTag.mockResolvedValue({ data: { tagEmailActivity: true } });
      render(<EmailTab clientId="client-1" />);
      const dialog = await openEditor('October Sale');
      const preview = within(dialog).getByRole('region', { name: 'Current tags' });
      // The suggestions, marked as such until someone changes them.
      expect(within(preview).getByText('Suggested')).toBeInTheDocument();
      expect(within(preview).getByText('Designed')).toBeInTheDocument();
      expect(within(preview).getByText('Offer')).toBeInTheDocument();
      expect(within(preview).getByText('Blue Mug')).toBeInTheDocument();

      await userEvent.selectOptions(within(dialog).getByLabelText('Intent'), 'launch');
      expect(within(preview).getByText('Launch')).toBeInTheDocument();
      expect(within(preview).queryByText('Offer')).not.toBeInTheDocument();
      expect(within(preview).getByText('Not saved')).toBeInTheDocument();
      expect(within(preview).queryByText('Suggested')).not.toBeInTheDocument();

      await userEvent.click(within(preview).getByRole('button', { name: 'Remove Blue Mug' }));
      expect(within(preview).queryByText('Blue Mug')).not.toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Products Choose products' })).toBeInTheDocument();
      await userEvent.selectOptions(within(dialog).getByLabelText('Format'), '');
      await userEvent.selectOptions(within(dialog).getByLabelText('Intent'), '');
      expect(within(preview).getByText('No tags yet.')).toBeInTheDocument();

      await userEvent.selectOptions(within(dialog).getByLabelText('Intent'), 'story');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));
      expect(mockTag).toHaveBeenCalledWith({ variables: { activityId: 'act-1', input: { format: null, intent: 'story', productIds: [] } } });
    });

    it('shows no status on approved tags that have not been changed', async () => {
      render(<EmailTab clientId="client-1" />);
      const dialog = await openEditor('Welcome');
      const preview = within(dialog).getByRole('region', { name: 'Current tags' });
      expect(within(preview).getByText('Plain text')).toBeInTheDocument();
      expect(within(preview).getByText('Story')).toBeInTheDocument();
      expect(within(preview).queryByText(/Suggested|Not saved/)).not.toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Save' })).toBeInTheDocument();
    });

    it('shows the email\'s stats and leaves out what the provider did not report', async () => {
      const stats = (dialog: HTMLElement) => Object.fromEntries([...within(dialog).getByRole('region', { name: 'Email stats' })
        .querySelectorAll('dt')].map((term) => [term.textContent, term.nextElementSibling?.textContent]));
      accounts = [performance({ campaigns: [email('C1', 'October Sale', '900', '18', {
        activityId: 'act-1', sentAt: '2026-10-02T15:00:00.000Z', audiences: ['VIP', 'Newsletter'], recipients: '1000', opens: '420', clicks: '50',
      })] })];
      const { unmount } = render(<EmailTab clientId="client-1" />);
      expect(stats(await openEditor('October Sale'))).toEqual({
        Sent: 'Oct 2, 2026', Segments: 'VIP, Newsletter', Recipients: '1,000', Opens: '420 (42.0%)', Clicks: '50 (5.0%)',
        Revenue: '$900.00', Orders: '18', 'Revenue per recipient': '$0.90', 'Conversion rate': '1.8%',
      });
      unmount();

      // A flow with recipients but no opens or clicks reported, and no send date or segments.
      accounts = [performance()];
      render(<EmailTab clientId="client-1" />);
      expect(stats(await openEditor('Welcome'))).toEqual({
        Recipients: '400', Revenue: '$500.50', Orders: '10', 'Revenue per recipient': '$1.251', 'Conversion rate': '2.5%',
      });
    });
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
