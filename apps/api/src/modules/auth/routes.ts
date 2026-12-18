import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { forgotPasswordSchema, loginSchema, resetPasswordSchema, signupSchema, tokenSchema } from '@muster/shared';
import type { AppEnv, Deps } from '../../context';
import { users } from '../../db/schema';
import { AppError, badRequest, conflict } from '../../lib/errors';
import { dummyVerify, hashPassword, isCommonPassword, verifyPassword } from '../../lib/password';
import { validate } from '../../lib/validate';
import { clientIp, requireAuth } from '../../middleware/auth';
import {
  clearRefreshCookie, consumeEmailToken, findUserByEmail, issueEmailToken, publicUser, readRefreshCookie,
  revokeAllSessions, revokeSession, rotateSession, sendVerificationEmail, startSession,
} from './service';
import { sha256 } from '../../lib/crypto';
import { authSessions } from '../../db/schema';

const tooMany = () => new AppError(429, 'RATE_LIMITED', 'Too many attempts. Please wait 15 minutes and try again.');

export const authRoutes = (deps: Deps) =>
  new Hono<AppEnv>()
    // FR-1.1 Sign up
    .post('/signup', validate('json', signupSchema), async (c) => {
      const { fullName, email, password } = c.req.valid('json');
      const ip = clientIp(c, deps.config.trustProxy);
      if (deps.limits.signup.isLimited(ip)) throw tooMany();
      deps.limits.signup.hit(ip);
      if (isCommonPassword(password)) throw badRequest('Choose a less common password', { password: 'This password is too common' });
      if (await findUserByEmail(deps, email)) throw conflict('An account with this email already exists', { email: 'Already registered — sign in instead' });

      const [user] = await deps.db.insert(users).values({ email, fullName, passwordHash: await hashPassword(password) }).returning();
      await sendVerificationEmail(deps, user!);
      const accessToken = await startSession(c, deps, user!.id, ip);
      return c.json({ accessToken, user: publicUser(user!) }, 201);
    })

    // FR-1.6 Sign in (with lockout after 5 failures per email+IP in 15 min)
    .post('/login', validate('json', loginSchema), async (c) => {
      const { email, password, remember } = c.req.valid('json');
      const ip = clientIp(c, deps.config.trustProxy);
      const key = `${email}|${ip}`;
      if (deps.limits.login.isLimited(key)) throw tooMany();
      // Count the attempt now, not after the slow hash check: parallel requests must not all slip through.
      deps.limits.login.hit(key);

      const user = await findUserByEmail(deps, email);
      const ok = user?.passwordHash ? await verifyPassword(user.passwordHash, password) : await dummyVerify(password);
      if (!user || !ok) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
      }
      deps.limits.login.reset(key);
      await deps.db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
      const accessToken = await startSession(c, deps, user.id, ip, remember);
      return c.json({ accessToken, user: publicUser(user) });
    })

    // Rotating refresh (cookie) → new access token
    .post('/refresh', async (c) => c.json({ accessToken: await rotateSession(c, deps) }))

    .post('/logout', async (c) => {
      const token = readRefreshCookie(c);
      if (token) {
        const [s] = await deps.db.select({ id: authSessions.id }).from(authSessions).where(eq(authSessions.refreshTokenHash, sha256(token))).limit(1);
        if (s) await revokeSession(deps, s.id);
      }
      clearRefreshCookie(c, deps);
      return c.json({ ok: true });
    })

    .post('/verify-email', validate('json', tokenSchema), async (c) => {
      const userId = await consumeEmailToken(deps, c.req.valid('json').token, 'verify_email');
      await deps.db.update(users).set({ emailVerifiedAt: new Date(), updatedAt: new Date() }).where(eq(users.id, userId));
      return c.json({ ok: true });
    })

    .post('/resend-verification', requireAuth(deps), async (c) => {
      const [user] = await deps.db.select().from(users).where(eq(users.id, c.var.auth.userId)).limit(1);
      if (!user || user.emailVerifiedAt) return c.json({ ok: true });
      if (deps.limits.emailSend.isLimited(user.email)) throw tooMany();
      deps.limits.emailSend.hit(user.email);
      await sendVerificationEmail(deps, user);
      return c.json({ ok: true });
    })

    // FR-1.7 Password reset — always answers OK so emails cannot be enumerated
    .post('/forgot-password', validate('json', forgotPasswordSchema), async (c) => {
      const { email } = c.req.valid('json');
      const user = await findUserByEmail(deps, email);
      if (user && !deps.limits.emailSend.isLimited(email)) {
        deps.limits.emailSend.hit(email);
        const token = await issueEmailToken(deps, user.id, 'reset_password');
        const link = `${deps.config.appUrl}/reset-password?token=${token}`;
        await deps.mailer.send({
          to: user.email,
          subject: 'Reset your Muster password',
          text: `Hi ${user.fullName},\n\nReset your password: ${link}\n\nThe link is valid for 30 minutes. If you did not ask for this, ignore this email.`,
          link,
        });
      }
      return c.json({ ok: true });
    })

    .post('/reset-password', validate('json', resetPasswordSchema), async (c) => {
      const { token, password } = c.req.valid('json');
      if (isCommonPassword(password)) throw badRequest('Choose a less common password', { password: 'This password is too common' });
      const userId = await consumeEmailToken(deps, token, 'reset_password');
      await deps.db.update(users).set({ passwordHash: await hashPassword(password), updatedAt: new Date() }).where(eq(users.id, userId));
      await revokeAllSessions(deps, userId); // FR-1.7: sign out everywhere after a reset
      clearRefreshCookie(c, deps);
      return c.json({ ok: true });
    });
