import type { Database } from "../db/pool.js";

/** One per browser or device, so far more than anyone needs. */
export const MAX_SUBSCRIPTIONS_PER_USER = 20;

export interface PushSubscriptionRecord {
  id: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

interface Row {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

function toRecord(row: Row): PushSubscriptionRecord {
  return { id: row.id, userId: row.user_id, endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth };
}

export function createPushSubscriptionRepository(db: Database) {
  return {
    /** Re-subscribing the same browser/device (same endpoint) updates its
     * keys rather than creating a duplicate row. Past the limit, the
     * user's oldest subscriptions make room for the new one. */
    async upsert(
      userId: string,
      endpoint: string,
      p256dh: string,
      auth: string
    ): Promise<PushSubscriptionRecord> {
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        // One at a time per user, so simultaneous requests can't exceed
        // the limit. clock_timestamp(), because now() is when the
        // transaction began, which may be before it waited here.
        await client.query(`SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE`, [userId]);
        const result = await client.query<Row>(
          `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at)
           VALUES ($1, $2, $3, $4, clock_timestamp())
           ON CONFLICT (endpoint) DO UPDATE
             SET user_id = $1, p256dh = $3, auth = $4, created_at = clock_timestamp()
           RETURNING id, user_id, endpoint, p256dh, auth`,
          [userId, endpoint, p256dh, auth]
        );
        const row = result.rows[0];
        if (!row) throw new Error("Insert returned no row");
        await client.query(
          `DELETE FROM push_subscriptions WHERE id IN (
             SELECT id FROM push_subscriptions WHERE user_id = $1
             ORDER BY created_at DESC, id OFFSET $2)`,
          [userId, MAX_SUBSCRIPTIONS_PER_USER]
        );
        await client.query("COMMIT");
        return toRecord(row);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },

    async listForUser(userId: string): Promise<PushSubscriptionRecord[]> {
      const result = await db.query<Row>(
        `SELECT id, user_id, endpoint, p256dh, auth FROM push_subscriptions
         WHERE user_id = $1 ORDER BY created_at DESC, id LIMIT $2`,
        [userId, MAX_SUBSCRIPTIONS_PER_USER]
      );
      return result.rows.map(toRecord);
    },

    async deleteByEndpoint(endpoint: string): Promise<void> {
      await db.query(`DELETE FROM push_subscriptions WHERE endpoint = $1`, [endpoint]);
    },

    async deleteForUser(endpoint: string, userId: string): Promise<boolean> {
      const result = await db.query(
        `DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2`,
        [endpoint, userId]
      );
      return (result.rowCount ?? 0) > 0;
    },
  };
}

export type PushSubscriptionRepository = ReturnType<typeof createPushSubscriptionRepository>;
