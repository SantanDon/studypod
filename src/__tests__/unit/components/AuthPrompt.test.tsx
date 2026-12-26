import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthPromptModal, GuestBanner } from '@/components/auth/AuthPrompt';
import { GUEST_LIMITS } from '@/lib/utils/contextUtils';

const { closeAuthPrompt, navigate, useGuest } = vi.hoisted(() => ({
  closeAuthPrompt: vi.fn(),
  navigate: vi.fn(),
  useGuest: vi.fn(),
}));
vi.mock('@/hooks/useGuest', () => ({ useGuest }));
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate }));

function showLimit(authPromptFeature: string, usageAvailable = true) {
  useGuest.mockReturnValue({ authPromptFeature, usageAvailable, authPromptOpen: true, closeAuthPrompt });
  render(<AuthPromptModal />);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('guest limits', () => {
  it.each([
    ['create notebook', 'Guest notebook limit', `${GUEST_LIMITS.notebooks} guest notebooks in this browser`],
    ['notebooks', 'Guest notebook limit', `${GUEST_LIMITS.notebooks} guest notebooks in this browser`],
    ['add more sources', 'Guest source limit', `${GUEST_LIMITS.sourcesPerNotebook} sources per guest notebook`],
    ['send more messages', 'Guest message limit', `${GUEST_LIMITS.messagesPerNotebook} messages per guest notebook`],
  ])('explains the limit for %s and how to return and back up', (feature, name, allowance) => {
    showLimit(feature);
    const dialog = screen.getByRole('dialog', { name });
    expect(dialog.textContent).toContain(allowance);
    expect(dialog.textContent).toContain('stay in this browser, separate from your account');
    expect(dialog.textContent).toContain('sign out and choose Continue as Guest');
    expect(dialog.textContent).toMatch(/profile menu.*Backup.*Download guest notebooks/);
    expect(dialog.textContent).not.toMatch(/unlimited|unlock|podcast|cloud AI|automatic/i);
    expect(dialog.className).toContain('overflow-y-auto');
    expect(dialog.className).toContain('max-h-[90dvh]');
  });

  it('keeps a storage error separate from a used allowance', () => {
    showLimit('add more sources', false);
    const dialog = screen.getByRole('dialog', { name: 'Guest storage unavailable' });
    expect(dialog.textContent).toContain('allows site data');
    expect(dialog.textContent).not.toMatch(/source limit/i);
  });

  it.each([
    ['Create account', '/auth?mode=cloud-signup'],
    ['Sign in', '/auth?mode=cloud-login'],
  ])('opens the right account form for %s', (name, route) => {
    showLimit('notebooks');
    fireEvent.click(screen.getByRole('button', { name }));
    expect(closeAuthPrompt).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(route);
  });

  it('lets the guest return without navigating', () => {
    showLimit('send more messages');
    fireEvent.click(screen.getByRole('button', { name: 'Continue as Guest' }));
    expect(closeAuthPrompt).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('shows the current guest allowance and opens signup from the banner', () => {
    useGuest.mockReturnValue({ isGuest: true, usageAvailable: true, remainingNotebooks: 1 });
    const { rerender } = render(<GuestBanner />);
    expect(screen.getByRole('region', { name: 'Guest account' })).toBeTruthy();
    expect(screen.getByText('Guest · 1 notebook left')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(navigate).toHaveBeenCalledWith('/auth?mode=cloud-signup');
    useGuest.mockReturnValue({ isGuest: false });
    rerender(<GuestBanner />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
