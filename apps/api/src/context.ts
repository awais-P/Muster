import type { Role } from '@muster/shared';
import type { Config } from './env';
import type { DB } from './db/client';
import type { Mailer } from './lib/mailer';
import { RateLimiter } from './lib/rate-limit';
import type { Hub } from './realtime/hub';

/** Everything a route needs, created once in createApp and passed down (easy to swap in tests). */
export type Deps = {
  db: DB;
  config: Config;
  mailer: Mailer;
  /** Session ids revoked since start-up; access tokens for them are refused immediately. */
  revokedSessions: Set<string>;
  /** Real-time hub: presence, knocks and broadcasts (Socket.io attached in index.ts). */
  hub: Hub;
  limits: {
    login: RateLimiter; // 5 failures / 15 min per email+IP (FR-1.6)
    signup: RateLimiter; // 10 / hour per IP
    emailSend: RateLimiter; // 3 / hour per email (verification and reset mails)
    invite: RateLimiter; // 50 / hour per membership
  };
};

export type AuthCtx = { userId: string; sessionId: string };
export type MemberCtx = {
  org: { id: string; name: string; slug: string };
  membership: { id: string; role: Role };
};

export type AppEnv = { Variables: { auth: AuthCtx; member: MemberCtx } };

export function createLimits(): Deps['limits'] {
  return {
    login: new RateLimiter(5, 15 * 60_000),
    signup: new RateLimiter(10, 60 * 60_000),
    emailSend: new RateLimiter(3, 60 * 60_000),
    invite: new RateLimiter(50, 60 * 60_000),
  };
}
