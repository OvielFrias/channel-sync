import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataRequestDownload } from './DataRequestDownload';

const query = vi.hoisted(() => vi.fn());
vi.mock('@apollo/client/react', () => ({ useApolloClient: () => ({ query }) }));

describe('DataRequestDownload', () => {
  const createObjectURL = vi.fn(() => 'blob:export');
  const revokeObjectURL = vi.fn();
  let clicked: HTMLAnchorElement | undefined;

  beforeEach(() => {
    query.mockReset();
    clicked = undefined;
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked = this; });
  });
  afterEach(() => vi.restoreAllMocks());

  it('downloads the export for the request as a JSON file', async () => {
    query.mockResolvedValue({ data: { shopifyDataRequestExport: '{"requestId":"9001","orders":[]}' } });
    render(<DataRequestDownload clientId="c1" requestKey="int-1:9001" />);

    await userEvent.setup().click(screen.getByRole('button', { name: /Download customer data/ }));

    expect(query).toHaveBeenCalledWith(expect.objectContaining({ variables: { clientId: 'c1', requestKey: 'int-1:9001' }, fetchPolicy: 'no-cache' }));
    expect(clicked?.download).toBe('shopify-data-request-9001.json');
    expect(clicked?.href).toBe('blob:export');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:export');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says only managers can download when the server refuses', async () => {
    query.mockRejectedValue(Object.assign(new Error('Client or resource unavailable'), { errors: [{ extensions: { code: 'FORBIDDEN' } }] }));
    render(<DataRequestDownload clientId="c1" requestKey="int-1:9001" />);

    await userEvent.setup().click(screen.getByRole('button', { name: /Download customer data/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Only client managers can download this.');
    expect(clicked).toBeUndefined();
  });

  it('offers a retry for any other failure', async () => {
    query.mockRejectedValue(new Error('Network error'));
    render(<DataRequestDownload clientId="c1" requestKey="int-1:9001" />);

    await userEvent.setup().click(screen.getByRole('button', { name: /Download customer data/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent('The download failed. Try again.');
  });
});
