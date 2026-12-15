// Old Studio versions initialized a UUID before GuestContext mounted.
// Keep local owner IDs unchanged so existing notebooks remain accessible.
export function guestRequestId(value: string | null): string | undefined {
  if (value && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value)) return 'guest_' + value;
  return value && /^guest_[A-Za-z0-9_-]{12,128}$/.test(value) ? value : undefined;
}
