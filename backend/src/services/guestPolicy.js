import { AsyncLocalStorage } from 'node:async_hooks';

// Independent of provider selection. Clearing a BYOK context must never
// turn a guest request into one billed to the host.
const guestRequest = new AsyncLocalStorage();
export const runAsGuest = callback => guestRequest.run(true, callback);
export const isGuestRequest = () => guestRequest.getStore() === true;
