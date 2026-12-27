import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  Toast, ToastAction, ToastClose, ToastDescription,
  ToastProvider, ToastTitle, ToastViewport,
} from '@/components/ui/toast';

describe('Retry notification', () => {
  const renderNotification = (onRetry = vi.fn()) => render(
    <ToastProvider>
      <Toast defaultOpen duration={Infinity} variant="destructive">
        <div>
          <ToastTitle>AI Temporarily Unavailable</ToastTitle>
          <ToastDescription>Your draft is still available. Retry shortly.</ToastDescription>
        </div>
        <ToastAction altText="Retry sending message" onClick={onRetry}>Retry</ToastAction>
        <ToastClose />
      </Toast>
      <ToastViewport />
    </ToastProvider>,
  );

  it('keeps the visible item in a native list with a separate live announcement', async () => {
    renderNotification();

    const list = screen.getByRole('list');
    const item = within(list).getByRole('listitem');
    expect(item.tagName).toBe('LI');
    expect(item.parentElement).toBe(list);
    expect(item).not.toHaveAttribute('role');
    expect(item).toBeVisible();
    expect(item).toHaveTextContent('AI Temporarily Unavailable');

    const announcement = screen.getByRole('status');
    expect(list).not.toContainElement(announcement);
    expect(announcement).toHaveAttribute('aria-live', 'assertive');
    await waitFor(() => expect(announcement).toHaveTextContent('AI Temporarily Unavailable'));
    expect(announcement).toHaveTextContent('Your draft is still available. Retry shortly.');
    expect(announcement).toHaveTextContent('Retry sending message');
  });

  it('pauses the timeout while focused and resumes after leaving the notification', () => {
    vi.useFakeTimers();
    try {
      render(
        <ToastProvider>
          <Toast duration={5000}><ToastTitle>Saved</ToastTitle><ToastClose /></Toast>
          <ToastViewport />
        </ToastProvider>,
      );
      const close = screen.getByRole('button', { name: 'Dismiss notification' });
      act(() => { vi.advanceTimersByTime(2000); });
      act(() => close.focus());
      act(() => { vi.advanceTimersByTime(5000); });
      expect(close).toBeInTheDocument();
      act(() => close.blur());
      act(() => { vi.advanceTimersByTime(3000); });
      expect(close).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('supports keyboard access to the action and dismissal without retrying', () => {
    const onRetry = vi.fn();
    renderNotification(onRetry);
    const list = screen.getByRole('list');
    const item = screen.getByRole('listitem');
    const retry = screen.getByRole('button', { name: 'Retry' });

    fireEvent.keyDown(document, { key: 'F8', code: 'F8' });
    expect(list).toHaveFocus();
    fireEvent.keyDown(list, { key: 'Tab' });
    expect(item).toHaveFocus();
    fireEvent.keyDown(item, { key: 'Tab' });
    expect(retry).toHaveFocus();
    fireEvent.keyDown(retry, { key: 'Escape' });
    expect(item).not.toBeInTheDocument();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('keeps hidden guards out of the tab sequence each time a notification appears', async () => {
    const user = userEvent.setup();
    const viewportRef = React.createRef<HTMLOListElement>();
    const fixture = (open: boolean) => (
      <>
        <button>Before</button>
        <ToastProvider>
          {open && (
            <Toast duration={Infinity}>
              <ToastTitle>Saved</ToastTitle>
              <ToastClose />
            </Toast>
          )}
          <ToastViewport ref={viewportRef} />
        </ToastProvider>
        <button>After</button>
      </>
    );
    const { rerender } = render(fixture(false));
    expect(viewportRef.current).toBe(screen.getByRole('list'));
    for (let cycle = 0; cycle < 2; cycle++) {
      rerender(fixture(true));
      const item = await screen.findByRole('listitem');
      const close = screen.getByRole('button', { name: 'Dismiss notification' });
      await waitFor(() => {
        expect(screen.getByRole('region').querySelector('[aria-hidden="true"][tabindex="0"]')).toBeNull();
      });
      await user.click(screen.getByText('Before'));
      await user.tab();
      expect(item).toHaveFocus();
      await user.tab();
      expect(close).toHaveFocus();
      await user.tab();
      expect(screen.getByText('After')).toHaveFocus();
      await user.tab({ shift: true });
      expect(close).toHaveFocus();
      await user.tab({ shift: true });
      expect(item).toHaveFocus();
      await user.tab({ shift: true });
      expect(screen.getByText('Before')).toHaveFocus();
      rerender(fixture(false));
    }
  });

  it('lets the user dismiss a failure notification without retrying', () => {
    const onRetry = vi.fn();
    renderNotification(onRetry);

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));

    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('keeps the retry action available', () => {
    const onRetry = vi.fn();
    renderNotification(onRetry);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
