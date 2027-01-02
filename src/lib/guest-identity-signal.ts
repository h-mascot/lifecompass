// Cross-tab signal for session-establishing and session-ending transitions.
//
// The session cookie is HttpOnly and is never read here. The payload carries
// no identity data: only the fact that an identity transition happened
// somewhere on this origin. Guest tabs treat the signal as a discontinuity —
// because continuity cannot be proven, retained guest work is discarded
// instead of shown or exported.

const CHANNEL_NAME = "life-compass:guest-identity";
const EPOCH_KEY = "life-compass:guest-identity-epoch";

type Listener = () => void;

export function broadcastGuestIdentityChange() {
  const payload = JSON.stringify({ n: crypto.randomUUID() });
  try {
    localStorage.setItem(EPOCH_KEY, payload);
  } catch {
    // The storage-event fallback is best effort; the channel below still
    // covers same-process tabs.
  }
  try {
    const channel = new BroadcastChannel(CHANNEL_NAME);
    channel.postMessage(payload);
    channel.close();
  } catch {
    // A tab without BroadcastChannel support relies on the storage event.
  }
}

// Current identity generation as written by any transition on this origin.
// Returns the marker's raw value (null when no transition has ever been
// written) and throws when storage is unavailable — the caller treats a
// thrown read as uncertain continuity and withholds retained work. The value
// is a random nonce: no answers or account identifiers.
export function readGuestIdentityEpoch(): string | null {
  return window.localStorage.getItem(EPOCH_KEY);
}

export function subscribeGuestIdentityChange(listener: Listener) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === EPOCH_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = () => listener();
  } catch {
    // No channel: the storage event is the only cross-tab path.
  }
  return () => {
    window.removeEventListener("storage", onStorage);
    channel?.close();
  };
}
