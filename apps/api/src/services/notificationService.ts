import { generateRequestDetails, setVapidDetails } from "web-push";
import { createLimiter } from "../lib/limiter.js";
import { isPushEndpoint, sendPushRequest } from "../lib/pushEndpoint.js";
import type { PushSubscriptionRepository } from "../repositories/pushSubscriptionRepository.js";

/** Push requests in progress at once, for all users together. */
export const MAX_ACTIVE_PUSHES = 50;
/** Pushes that may wait for one of those places. Any beyond this are
 * dropped; what they announce is in the inbox either way. */
export const MAX_WAITING_PUSHES = 200;

export interface NotificationPayload {
  title: string;
  body: string;
}

export interface NotificationServiceOptions {
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
}

/** The only text there is, whatever happened (docs/plans/checkoffs.md). The
 * service worker has the same one, for a push that it can't read. */
export const NEUTRAL_NOTIFICATION: NotificationPayload = {
  title: "mekur",
  body: "You have something new in mekur.",
};

/**
 * Sends Web Push notifications. Payloads must stay generic -- the server
 * never has access to event titles/content (they're end-to-end encrypted),
 * so a notification can never have the event's actual title. This is a
 * natural consequence of the encryption model, not an extra restriction
 * bolted on here. It doesn't say what kind of message it is about either:
 * the server can't tell, and other people may see the screen.
 */
export function createNotificationService(
  pushSubscriptions: PushSubscriptionRepository,
  options: NotificationServiceOptions
) {
  setVapidDetails(options.vapidSubject, options.vapidPublicKey, options.vapidPrivateKey);

  // Both limits are per process and only hold work in progress. Nothing
  // depends on them being shared: with several instances, each applies its
  // own.
  const pushes = createLimiter(MAX_ACTIVE_PUSHES, MAX_WAITING_PUSHES);
  /** Users being notified now, with the payload to send them next, if any. */
  const notifying = new Map<string, NotificationPayload | null>();

  /** Sends to every device the user has subscribed. One failure doesn't
   * block others, and a dead/expired subscription is pruned. */
  async function sendToDevices(userId: string, payload: NotificationPayload): Promise<void> {
    const subscriptions = await pushSubscriptions.listForUser(userId);
    await Promise.all(
      subscriptions.map(async (sub) => {
        // Checked again here: the row may predate the current rules.
        if (!isPushEndpoint(sub.endpoint)) return;
        await pushes.run(async () => {
          try {
            const statusCode = await sendPushRequest(
              generateRequestDetails(
                { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
                JSON.stringify(payload)
              )
            );
            if (statusCode === 404 || statusCode === 410) {
              // Subscription is gone (browser unsubscribed, device reset,
              // etc.) -- prune it so we stop wasting time on it.
              await pushSubscriptions.deleteByEndpoint(sub.endpoint);
            }
          } catch {
            // Other failures (network blip, push service hiccup) are
            // swallowed rather than propagated: a notification failing to
            // send should never break the underlying action (creating/
            // resolving an event) that triggered it.
          }
        });
      })
    );
  }

  return {
    /** Notifies a user on all their devices, one round at a time. Calls
     * made during a round share a single round after it, which sends the
     * latest payload, so a burst shows as one or two notifications.
     * Resolves when this call has nothing left to do; that is at once if a
     * later round will cover it. */
    async notifyUser(userId: string, payload: NotificationPayload): Promise<void> {
      if (notifying.has(userId)) {
        notifying.set(userId, payload);
        return;
      }
      try {
        let next: NotificationPayload | null = payload;
        while (next) {
          notifying.set(userId, null);
          await sendToDevices(userId, next);
          next = notifying.get(userId) ?? null;
        }
      } finally {
        notifying.delete(userId);
      }
    },
  };
}

export type NotificationService = ReturnType<typeof createNotificationService>;
