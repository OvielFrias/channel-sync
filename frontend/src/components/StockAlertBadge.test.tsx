import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StockAlertBadge, StockWarningLine } from './StockAlertBadge';
import type { Notification } from '@/types';

function makeAlert(overrides: Partial<Notification> = {}): Notification {
  return {
    id: 'alert-1',
    clientId: 'c1',
    clientName: 'Alpha Brand',
    severity: 'WARNING',
    title: 'Low stock: Field Jacket — Size 101',
    message: '2 left, below the 5-unit threshold',
    metricType: 'inventory',
    metricKey: 'stock_units',
    subjectKey: 'variant-101',
    currentValue: '2',
    thresholdValue: '5',
    valueScale: 0,
    thresholdOperator: 'lt',
    sourceAt: '2026-10-28T02:00:00.000Z',
    createdAt: '2026-10-28T02:00:00.000Z',
    resolvedAt: null,
    ...overrides,
  };
}

describe('StockAlertBadge', () => {
  it('says nothing for a client with no open stock alert', () => {
    const { container } = render(<StockAlertBadge count={0} />);
    expect(container).toBeEmptyDOMElement();
    const { container: undefinedCount } = render(<StockAlertBadge count={undefined} />);
    expect(undefinedCount).toBeEmptyDOMElement();
  });

  it('shows the count so a dashboard card can flag a client', () => {
    const { rerender } = render(<StockAlertBadge count={1} />);
    expect(screen.getByText('Low stock')).toBeInTheDocument();

    rerender(<StockAlertBadge count={3} />);
    expect(screen.getByText('3 low stock')).toBeInTheDocument();
  });
});

describe('StockWarningLine', () => {
  it('links to the alerts page with the product that is low', () => {
    render(<StockWarningLine alerts={[makeAlert()]} />);

    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', '/alerts');
    expect(link).toHaveTextContent('Low stock: Field Jacket — Size 101');
    expect(link).toHaveAttribute('title', 'Low stock: Field Jacket — Size 101: 2 left, below the 5-unit threshold');
  });

  it('summarizes several low products on one line', () => {
    render(<StockWarningLine alerts={[makeAlert(), makeAlert({ id: 'alert-2', subjectKey: 'v2' })]} />);

    expect(screen.getByRole('link')).toHaveTextContent('2 products below their stock thresholds');
  });

  it('renders nothing when the client has no open stock alert', () => {
    const { container } = render(<StockWarningLine alerts={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
