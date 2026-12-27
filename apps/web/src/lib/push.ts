import { apiFetch } from "./http.js";
import type { Session } from "./session.js";

/** Converts a base64url VAPID public key into the Uint8Array shape
 * PushManager.subscribe() requires for applicationServerKey. The explicit
 * ArrayBuffer backing matters: applicationServerKey is typed as
 * BufferSource, which excludes SharedArrayBuffer-backed views. */
export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export function isPushSupported(): boolean {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export async function getExistingSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  await releasing;
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}


/** Requests notification permission, subscribes via the browser's Push API,
 * and registers the subscription with the server. Throws if the person
 * denies permission or the browser doesn't support push -- callers should
 * catch and show a friendly message rather than letting this crash the UI. */
export async function enablePushNotifications(session: Session): Promise<void> {
  if (!isPushSupported()) {
    throw new Error("Push notifications aren't supported in this browser.");
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("Notification permission was not granted.");
  }
  await releasing;

  const { publicKey: vapidPublicKey } = await apiFetch(null, "/push/vapid-public-key");
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
  });

  const json = subscription.toJSON();
  await apiFetch(session, "/push-subscriptions", {
    method: "POST",
    body: { endpoint: json.endpoint, keys: { p256dh: json.keys?.p256dh, auth: json.keys?.auth } },
  });
}

export async function disablePushNotifications(session: Session): Promise<void> {
  const subscription = await getExistingSubscription();
  if (!subscription) return;

  const endpoint = subscription.endpoint;
  await subscription.unsubscribe();

  // 404 is fine here: the server may have already pruned this subscription
  // (e.g. the push service reported it as gone), which isn't an error from
  // the person's point of view -- they wanted it off, and it's off.
  await apiFetch(session, "/push-subscriptions", { method: "DELETE", body: { endpoint }, allow: [404] });
}

/** The release in progress, if any. Reading or making a subscription waits
 * for it, so the next person to sign in here starts without one. */
let releasing: Promise<void> = Promise.resolve();
/** Longest that wait may take. The browser may be unable to reach its push
 * service. */
const RELEASE_WAIT_MS = 5000;

/**
 * Ends this browser's subscription when nobody is signed in any more. Runs
 * in the background and never fails: the caller doesn't wait for it.
 *
 * The browser's side works without a session, and is enough by itself: the
 * server drops a subscription once the push service says it is gone. With a
 * session whose token still works, the server's row goes at once too.
 */
export function releaseSubscription(session: Session | null): void {
  if (!isPushSupported()) return;
  const previous = releasing;
  const release = previous.then(() => endSubscription(session)).catch(() => {});
  releasing = Promise.race([release, new Promise<void>((resolve) => setTimeout(resolve, RELEASE_WAIT_MS))]);
}

async function endSubscription(session: Session | null): Promise<void> {
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (subscription && session) {
    // Not waited for: the server's answer changes nothing here.
    apiFetch(session, "/push-subscriptions", {
      method: "DELETE",
      body: { endpoint: subscription.endpoint },
      allow: [404],
      keepalive: true,
    }).catch(() => {});
  }
  // One failing doesn't stop the other.
  await Promise.allSettled([subscription?.unsubscribe(), closeShownNotifications(registration)]);
}

async function closeShownNotifications(registration: ServiceWorkerRegistration): Promise<void> {
  for (const notification of await registration.getNotifications()) notification.close();
}
