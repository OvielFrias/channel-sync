import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmRemoveDialog } from './ConfirmRemoveDialog';

describe('ConfirmRemoveDialog', () => {
  it('enables the button only once the name is typed exactly', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <ConfirmRemoveDialog
        title="Delete Acme?"
        notes={['This cannot be undone.']}
        confirmLabel="Delete client"
        typeToConfirm="Acme"
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );

    const button = screen.getByRole('button', { name: 'Delete client' });
    await user.type(screen.getByLabelText(/to confirm/i), 'acme');
    expect(button).toBeDisabled();
    await user.clear(screen.getByLabelText(/to confirm/i));
    await user.type(screen.getByLabelText(/to confirm/i), 'Acme');
    expect(button).toBeEnabled();
    await user.click(button);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('keeps a failure inside the dialog so the user can retry', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <ConfirmRemoveDialog
        title="Remove connection?"
        notes={['This cannot be undone.']}
        confirmLabel="Remove connection"
        onConfirm={() => Promise.reject(new Error('Turn off presentation mode to make changes.'))}
        onClose={onClose}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Remove connection' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Turn off presentation mode to make changes.');
    expect(screen.getByRole('button', { name: 'Remove connection' })).toBeEnabled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
