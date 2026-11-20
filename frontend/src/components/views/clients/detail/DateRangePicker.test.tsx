import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { DateRangeValue } from '@/lib/date-range';
import { DateRangePicker } from './DateRangePicker';

const LAST_30: DateRangeValue = { from: '2026-10-21', to: '2026-11-19', preset: '30d' };

function setup(value: DateRangeValue = LAST_30) {
  const onChange = vi.fn();
  const user = userEvent.setup();
  render(<DateRangePicker value={value} today="2026-11-19" onChange={onChange} />);
  return { onChange, user, openPicker: () => user.click(screen.getByRole('button', { name: /^Date range:/ })) };
}

describe('DateRangePicker', () => {
  it('labels the trigger with the current range and marks its quick range', async () => {
    const { openPicker } = setup();
    expect(screen.getByRole('button', { name: 'Date range: Last 30 days' })).toBeInTheDocument();

    await openPicker();
    expect(screen.getByRole('button', { name: 'Last 30 days' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Last 7 days' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps presets as presets and turns the other quick ranges into dates', async () => {
    const { onChange, user, openPicker } = setup();
    await openPicker();
    await user.click(screen.getByRole('button', { name: 'Last 7 days' }));
    expect(onChange).toHaveBeenLastCalledWith({ preset: '7d' });

    await openPicker();
    await user.click(screen.getByRole('button', { name: 'Last month' }));
    expect(onChange).toHaveBeenLastCalledWith({ from: '2026-10-01', to: '2026-10-31' });

    await openPicker();
    await user.click(screen.getByRole('button', { name: 'Last 14 days' }));
    expect(onChange).toHaveBeenLastCalledWith({ from: '2026-11-06', to: '2026-11-19' });
  });

  it('applies two picked days in either order and blocks future days', async () => {
    const { onChange, user, openPicker } = setup();
    await openPicker();
    expect(screen.getByRole('button', { name: 'November 20, 2026' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'November 12, 2026' }));
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    expect(screen.getByText('Pick the last day')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'November 3, 2026' }));
    expect(screen.getByText('Nov 3 – Nov 12, 2026')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onChange).toHaveBeenLastCalledWith({ from: '2026-11-03', to: '2026-11-12' });
  });

  it('refuses a range longer than the backend allows', async () => {
    const { onChange, user, openPicker } = setup({ from: '2025-11-01', to: '2025-11-01', preset: null });
    await openPicker();
    await user.click(screen.getByRole('button', { name: 'October 31, 2025' }));
    for (let i = 0; i < 12; i++) await user.click(screen.getByRole('button', { name: 'Next month' }));
    await user.click(screen.getByRole('button', { name: 'November 2, 2026' }));

    expect(screen.getByText('Pick 366 days or fewer.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    expect(onChange).not.toHaveBeenCalled();
  });
});
