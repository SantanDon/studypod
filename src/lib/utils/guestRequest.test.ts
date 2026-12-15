import { expect, it } from 'vitest';
import { guestRequestId } from './guestRequest';

it('keeps the original Studio owner while adapting UUIDs for guest requests', () => {
  const id = '11111111-2222-4333-8444-555555555555';
  expect(guestRequestId(id)).toBe('guest_' + id);
  expect(guestRequestId('guest_' + id)).toBe('guest_' + id);
  for (const invalid of [null, '', 'guest_', 'COOKIE_SESSION', 'other', id + ' invalid']) {
    expect(guestRequestId(invalid)).toBeUndefined();
  }
});
