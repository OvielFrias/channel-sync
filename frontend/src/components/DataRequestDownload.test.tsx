import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataRequestDownload } from './DataRequestDownload';

const apollo = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));
vi.mock('@apollo/client/react', () => ({ useApolloClient: () => apollo }));

const forbidden = () => Object.assign(new Error('Client or resource unavailable'), { errors: [{ extensions: { code: 'FORBIDDEN' } }] });

describe('DataRequestDownload', () => {
  const createObjectURL = vi.fn(() => 'blob:export');
  const revokeObjectURL = vi.fn();
  let clicked: HTMLAnchorElement | undefined;

  beforeEach(() => {
    apollo.query.mockReset();
    apollo.mutate.mockReset();
    clicked = undefined;
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked = this; });
  });
  afterEach(() => vi.restoreAllMocks());

  it('downloads the export, then marks the request sent only when asked', async () => {
    apollo.query.mockResolvedValue({ data: { shopifyDataRequestExport: '{"requestId":"9001","orders":[],"exportRevision":"rev-1"}' } });
    apollo.mutate.mockResolvedValue({ data: { markShopifyDataRequestSent: true } });
    const user = userEvent.setup();
    render(<DataRequestDownload clientId="c1" requestKey="int-1:9001" />);

    await user.click(screen.getByRole('button', { name: /Download customer data/ }));

    expect(apollo.query).toHaveBeenCalledWith(expect.objectContaining({ variables: { clientId: 'c1', requestKey: 'int-1:9001' }, fetchPolicy: 'no-cache' }));
    expect(clicked?.download).toBe('shopify-data-request-9001.json');
    expect(clicked?.href).toBe('blob:export');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:export');
    // Downloading alone does not close the request.
    expect(apollo.mutate).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /Mark as sent to store owner/ }));
    expect(apollo.mutate).toHaveBeenCalledWith(expect.objectContaining({ variables: { clientId: 'c1', requestKey: 'int-1:9001', exportRevision: 'rev-1' } }));
    expect(screen.getByText('Marked as sent.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the confirmation when downloading again, and does not confirm a request the server did not mark', async () => {
    apollo.query.mockResolvedValue({ data: { shopifyDataRequestExport: '{"orders":[],"exportRevision":"rev-1"}' } });
    apollo.mutate.mockResolvedValueOnce({ data: { markShopifyDataRequestSent: false } });
    apollo.mutate.mockResolvedValueOnce({ data: { markShopifyDataRequestSent: true } });
    const user = userEvent.setup();
    render(<DataRequestDownload clientId="c1" requestKey="int-1:9001" />);
    const mark = () => user.click(screen.getByRole('button', { name: /Mark as sent to store owner/ }));
    await user.click(screen.getByRole('button', { name: /Download customer data/ }));

    await mark();
    expect(await screen.findByRole('alert')).toHaveTextContent('That did not work. Try again.');
    expect(screen.queryByText('Marked as sent.')).not.toBeInTheDocument();
    await mark();
    expect(screen.getByText('Marked as sent.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Download customer data/ }));
    expect(screen.getByText('Marked as sent.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Mark as sent/ })).not.toBeInTheDocument();
  });

  it('asks for a download after a reload, and again when the server says the file is no longer the latest', async () => {
    // A fresh render stands in for a reload: no file was downloaded on this page.
    apollo.query.mockResolvedValueOnce({ data: { shopifyDataRequestExport: '{"orders":[],"exportRevision":"rev-1"}' } });
    apollo.query.mockResolvedValueOnce({ data: { shopifyDataRequestExport: '{"orders":[],"exportRevision":"rev-2"}' } });
    apollo.mutate.mockRejectedValueOnce(Object.assign(new Error('Download the latest export before marking the request sent'), { errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] }));
    apollo.mutate.mockRejectedValueOnce(new Error('Network error'));
    apollo.mutate.mockResolvedValueOnce({ data: { markShopifyDataRequestSent: true } });
    const user = userEvent.setup();
    render(<DataRequestDownload clientId="c1" requestKey="int-1:9001" />);
    const mark = () => user.click(screen.getByRole('button', { name: /Mark as sent to store owner/ }));
    const download = () => user.click(screen.getByRole('button', { name: /Download customer data/ }));

    await mark();
    expect(await screen.findByRole('alert')).toHaveTextContent('Download the latest export, send that file, then mark it sent.');
    expect(apollo.mutate).not.toHaveBeenCalled();
    await download();
    await mark();
    expect(await screen.findByRole('alert')).toHaveTextContent('Download the latest export, send that file, then mark it sent.');
    await download();
    await mark();
    expect(await screen.findByRole('alert')).toHaveTextContent('That did not work. Try again.');
    await mark();
    expect(screen.getByText('Marked as sent.')).toBeInTheDocument();
    expect(apollo.mutate).toHaveBeenLastCalledWith(expect.objectContaining({ variables: { clientId: 'c1', requestKey: 'int-1:9001', exportRevision: 'rev-2' } }));
  });

  it('does not offer a file without a revision as the one to mark sent', async () => {
    apollo.query.mockResolvedValue({ data: { shopifyDataRequestExport: '{"orders":[]}' } });
    const user = userEvent.setup();
    render(<DataRequestDownload clientId="c1" requestKey="int-1:9001" />);
    await user.click(screen.getByRole('button', { name: /Download customer data/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That did not work. Try again.');
    expect(clicked).toBeUndefined();
  });

  it('says only managers can download when the server refuses', async () => {
    apollo.query.mockRejectedValue(forbidden());
    render(<DataRequestDownload clientId="c1" requestKey="int-1:9001" />);

    await userEvent.setup().click(screen.getByRole('button', { name: /Download customer data/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Only client managers can do this.');
    expect(clicked).toBeUndefined();
  });

  it('offers a retry for any other failure', async () => {
    apollo.query.mockRejectedValue(new Error('Network error'));
    render(<DataRequestDownload clientId="c1" requestKey="int-1:9001" />);

    await userEvent.setup().click(screen.getByRole('button', { name: /Download customer data/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent('That did not work. Try again.');
  });
});
