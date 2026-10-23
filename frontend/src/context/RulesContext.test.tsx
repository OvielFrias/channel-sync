import { ApolloClient, ApolloLink, InMemoryCache, Observable } from '@apollo/client';
import { ApolloProvider } from '@apollo/client/react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThresholdRules } from '@/types';
import { RulesProvider, useRules } from './RulesContext';

// The provider only reads these two flags; keep the tests focused on the rules contract.
const auth = vi.hoisted(() => ({ isLoggedIn: true, isAdmin: true }));
const demo = vi.hoisted(() => ({ on: false }));
vi.mock('./AuthContext', () => ({ useAuth: () => auth }));
vi.mock('./DemoModeContext', () => ({ useDemoMode: () => demo }));

const DEFAULTS: ThresholdRules = { roasDrop: 20, merFloor: 2, cpaCeiling: 35, stockDays: 14 };
const SAVED: ThresholdRules = { roasDrop: 25, merFloor: 2.5, cpaCeiling: 40, stockDays: 21 };
const CHANGED: ThresholdRules = { roasDrop: 33, merFloor: 3, cpaCeiling: 50, stockDays: 28 };

interface Recorded {
  name: string;
  variables?: Record<string, unknown>;
}

interface Options {
  rules?: ThresholdRules;
  signedIn?: boolean;
  admin?: boolean;
  presenting?: boolean;
  failSave?: boolean;
}

/** Apollo link that answers the two rules operations and records every request. */
function testClient(options: Options) {
  const requests: Recorded[] = [];
  const link = new ApolloLink(operation => new Observable(observer => {
    requests.push({ name: operation.operationName ?? '', variables: operation.variables });
    if (operation.operationName === 'GetAlertRules') {
      observer.next({ data: { alertRules: options.rules ?? SAVED } });
      observer.complete();
    } else if (operation.operationName === 'UpdateAlertRules') {
      if (options.failSave) {
        observer.error(new Error('Save failed'));
      } else {
        observer.next({ data: { updateAlertRules: (operation.variables as { input: ThresholdRules }).input } });
        observer.complete();
      }
    } else {
      observer.next({ data: {} });
      observer.complete();
    }
  }));
  return { client: new ApolloClient({ link, cache: new InMemoryCache() }), requests };
}

function Probe() {
  const { rules, setRules, saveState, canEdit } = useRules();
  return (
    <div>
      <span data-testid="rules">{JSON.stringify(rules)}</span>
      <span data-testid="save">{saveState}</span>
      <span data-testid="can-edit">{String(canEdit)}</span>
      <button type="button" onClick={() => setRules({ ...CHANGED, roasDrop: 31 })}>first</button>
      <button type="button" onClick={() => setRules({ ...CHANGED, roasDrop: 32 })}>second</button>
      <button type="button" onClick={() => setRules(CHANGED)}>set</button>
    </div>
  );
}

async function renderRules(options: Options = {}) {
  auth.isLoggedIn = options.signedIn ?? true;
  auth.isAdmin = options.admin ?? true;
  demo.on = options.presenting ?? false;
  const { client, requests } = testClient(options);
  const view = render(
    <ApolloProvider client={client}>
      <RulesProvider>
        <Probe />
      </RulesProvider>
    </ApolloProvider>,
  );
  if (auth.isLoggedIn) {
    await waitFor(() => expect(screen.getByTestId('rules').textContent).toBe(JSON.stringify(options.rules ?? SAVED)));
  }
  return { requests, view, client };
}

function rules(): string {
  return screen.getByTestId('rules').textContent ?? '';
}

function saveState(): string {
  return screen.getByTestId('save').textContent ?? '';
}

describe('RulesProvider', () => {
  beforeEach(() => {
    auth.isLoggedIn = true;
    auth.isAdmin = true;
    demo.on = false;
  });

  it('loads the agency-wide rules from the server', async () => {
    const { requests, client } = await renderRules();
    expect(requests.filter(request => request.name === 'GetAlertRules')).toHaveLength(1);
    expect(rules()).toBe(JSON.stringify(SAVED));
    expect(screen.getByTestId('can-edit').textContent).toBe('true');
    expect(saveState()).toBe('idle');
    client.stop();
  });

  it('falls back to the defaults while signed out and never queries', async () => {
    const { requests, client } = await renderRules({ signedIn: false });
    expect(rules()).toBe(JSON.stringify(DEFAULTS));
    expect(screen.getByTestId('can-edit').textContent).toBe('false');
    expect(saveState()).toBe('idle');
    expect(requests).toHaveLength(0);
    client.stop();
  });

  it('updates locally at once and saves only the last slider position', async () => {
    const { requests, client } = await renderRules();
    fireEvent.click(screen.getByRole('button', { name: 'first' }));
    fireEvent.click(screen.getByRole('button', { name: 'second' }));
    fireEvent.click(screen.getByRole('button', { name: 'set' }));

    expect(rules()).toBe(JSON.stringify(CHANGED));
    expect(saveState()).toBe('saving');

    await waitFor(
      () => expect(requests.filter(request => request.name === 'UpdateAlertRules')).toHaveLength(1),
      { timeout: 2000 },
    );
    const update = requests.find(request => request.name === 'UpdateAlertRules');
    expect(update?.variables).toEqual({ input: CHANGED });
    await waitFor(() => expect(saveState()).toBe('saved'));
    expect(rules()).toBe(JSON.stringify(CHANGED));
    client.stop();
  });

  it('reports a failed save but keeps the chosen value', async () => {
    const { client } = await renderRules({ failSave: true });
    fireEvent.click(screen.getByRole('button', { name: 'set' }));
    await waitFor(() => expect(saveState()).toBe('error'), { timeout: 2000 });
    expect(rules()).toBe(JSON.stringify(CHANGED));
    client.stop();
  });

  it.each([
    ['a non-admin', { admin: false }],
    ['presentation mode', { presenting: true }],
  ])('does not let %s change the rules', async (_label, options: Options) => {
    const { requests, client } = await renderRules(options);
    expect(screen.getByTestId('can-edit').textContent).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'set' }));
    await waitFor(() => expect(rules()).toBe(JSON.stringify(SAVED)));
    expect(saveState()).toBe('idle');
    expect(requests.filter(request => request.name === 'UpdateAlertRules')).toHaveLength(0);
    client.stop();
  });
});
