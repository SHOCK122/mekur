import type { FastifyInstance } from "fastify";
import { sha256Base64 } from "@schedule-app/crypto";
import {
  InvalidInviteCodeError,
  UsernameTakenError,
  type UserRepository,
} from "../repositories/userRepository.js";
import type { RegistrationMode } from "../config.js";
import { hashInviteCode } from "../lib/inviteCode.js";
import { RegisterRequestSchema, LoginRequestSchema } from "../schemas.js";

// Session tokens previously never expired, meaning a stolen token stayed
// valid forever. 30 days balances that against not forcing constant
// re-logins on a personal calendar; agent clients should use API keys
// (which are individually revocable) rather than long-lived JWTs.
const TOKEN_TTL = "30d";

function publicUser(user: { id: string; username: string; displayName: string; publicKey: string; createdAt: string }) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    publicKey: user.publicKey,
    createdAt: user.createdAt,
  };
}

export function registerAuthRoutes(
  app: FastifyInstance,
  users: UserRepository,
  { authRateLimitMax, registrationMode }: { authRateLimitMax: number; registrationMode: RegistrationMode }
) {
  // Login and registration get a much tighter rate limit than the rest of
  // the API: an unthrottled login endpoint is directly brute-forceable,
  // and registration is the obvious spam/enumeration target.
  const authRateLimit = {
    config: {
      rateLimit: { max: authRateLimitMax, timeWindow: "1 minute" },
    },
  };

  // Public, so the sign-up form can show an invite-code field, or say
  // sign-ups are closed, before anyone fills it in.
  app.get("/registration", async () => ({ mode: registrationMode }));

  app.post("/users", authRateLimit, async (request, reply) => {
    if (registrationMode === "closed") {
      return reply.code(403).send({ error: "Sign-ups are closed" });
    }
    const parsed = RegisterRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid request", details: parsed.error.issues });
    }
    const { username, displayName, publicKey, authKey, authSalt, inviteCode } = parsed.data;

    // Checked before the username, so without a code nobody learns
    // anything from this endpoint. Missing, wrong and already-used codes
    // get one answer.
    let inviteCodeHash: string | undefined;
    if (registrationMode === "invite") {
      if (!inviteCode?.trim()) {
        return reply.code(403).send({ error: "An invite code is required" });
      }
      inviteCodeHash = hashInviteCode(inviteCode);
    }

    // The server hashes the received authKey itself; it never trusts or
    // stores a value the client claims is already hashed. This ensures a
    // leaked stored hash isn't, by itself, a replayable credential.
    const authHash = sha256Base64(authKey);

    try {
      const user = await users.create(
        { username, displayName, publicKey, authSalt, authHash },
        { inviteCodeHash }
      );
      const token = app.jwt.sign({ userId: user.id }, { expiresIn: TOKEN_TTL });
      return reply.code(201).send({ user: publicUser(user), token });
    } catch (err) {
      if (err instanceof InvalidInviteCodeError) {
        return reply.code(403).send({ error: "That invite code isn't valid" });
      }
      if (err instanceof UsernameTakenError) {
        return reply.code(409).send({ error: "Username already taken" });
      }
      throw err;
    }
  });

  app.post("/sessions", authRateLimit, async (request, reply) => {
    const parsed = LoginRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid request", details: parsed.error.issues });
    }
    const { username, authKey, publicKey } = parsed.data;

    const user = await users.findByUsername(username);
    if (!user || sha256Base64(authKey) !== user.authHash) {
      // Same error for "no such user" and "wrong key" so login can't be
      // used to enumerate valid usernames.
      return reply.code(401).send({ error: "Invalid username or password" });
    }

    // Self-heal a stale public key. Accounts created before the identity
    // keypair was derived from the password registered a RANDOM key whose
    // private half was discarded, so nothing sealed to it can be opened.
    // The key the client derives is authoritative -- it's the only one
    // anyone holds the private half of.
    //
    // This lives here, not behind its own endpoint, because swapping an
    // account's public key redirects every future invitation to whoever
    // holds the new private key. Only a request that has just proven
    // knowledge of the password may do that; a stolen JWT or API key must
    // not.
    if (publicKey && publicKey !== user.publicKey) {
      await users.updatePublicKey(user.id, publicKey);
      user.publicKey = publicKey;
    }

    const token = app.jwt.sign({ userId: user.id }, { expiresIn: TOKEN_TTL });
    return reply.send({ user: publicUser(user), token });
  });

  // Returns the auth salt for a username, so a client can re-derive its
  // keys before attempting login. Deliberately public (no auth required)
  // since a user needs it before they have a token — but note this does
  // confirm whether a username exists, a small, accepted trade-off.
  app.get<{ Params: { username: string } }>(
    "/users/:username/salt",
    async (request, reply) => {
      const user = await users.findByUsername(request.params.username);
      if (!user) return reply.code(404).send({ error: "Not found" });
      return reply.send({ authSalt: user.authSalt });
    }
  );
}
