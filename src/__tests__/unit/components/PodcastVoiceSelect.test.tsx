import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PodcastVoiceSelect from '@/components/notebook/PodcastVoiceSelect';
import { KOKORO_VOICES } from '@/lib/tts/kokoroTTSProvider';

const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
beforeEach(() => Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() }));
afterEach(() => {
  cleanup();
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

describe('podcast voice selection', () => {
  it('keeps narrow closed controls concise while exposing the complete selected voice to assistive technology', () => {
    const { rerender } = render(<><label htmlFor="voice">Narrator Voice</label><PodcastVoiceSelect id="voice" value="am_onyx" onValueChange={vi.fn()} preferredGender="male" /></>);
    const trigger = screen.getByRole('combobox', { name: 'Narrator Voice' });
    expect(trigger).toHaveTextContent(/^Onyx$/);
    expect(trigger).toHaveAccessibleDescription('Onyx (American Male)');
    rerender(<><label htmlFor="voice">Narrator Voice</label><PodcastVoiceSelect id="voice" value="af_nova" onValueChange={vi.fn()} preferredGender="male" /></>);
    expect(trigger).toHaveTextContent(/^Nova$/);
    expect(trigger).toHaveAccessibleDescription('Nova (American Female)');
  });

  it('retains every full voice label and sends the original voice ID on selection', async () => {
    const onValueChange = vi.fn();
    render(<PodcastVoiceSelect id="voice" value="am_onyx" onValueChange={onValueChange} preferredGender="female" />);
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(Object.keys(KOKORO_VOICES).length);
    for (const voice of Object.values(KOKORO_VOICES)) expect(screen.getByRole('option', { name: voice.name })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'Nova (American Female)' }));
    expect(onValueChange).toHaveBeenCalledWith('af_nova');
  });
});
