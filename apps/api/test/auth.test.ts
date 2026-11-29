import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authSessions } from '../src/db/schema';
import { setup, type Harness } from './helpers';

let h: Harness;
beforeAll(async () => { h = await setup(); });
afterAll(async () => { await h.close(); });

describe('FR-1.1 sign up', () => {
  it('creates the account, starts a session and emails a verification link', async () => {
    const r = await h.call('POST', '/auth/signup', { body: { email: 'Ayesha@Example.com ', fullName: 'Ayesha Khan', password: 'a long good password' } });
    expect(r.status).toBe(201);
    expect(r.body.accessToken).toBeTypeOf('string');
    expect(r.body.user).toMatchObject({ email: 'ayesha@example.com', fullName: 'Ayesha Khan', emailVerified: false });
    expect(r.cookie).toMatch(/^muster_rt=/);
    expect(h.lastLink('ayesha@example.com')).toContain('/verify-email?token=');
  });

  it('rejects a duplicate email (case-insensitive) and common passwords', async () => {
    const dup = await h.call('POST', '/auth/signup', { body: { email: 'AYESHA@example.com', fullName: 'X Y', password: 'another good password' } });
    expect(dup.status).toBe(409);
    expect(dup.body.error.fields.email).toBeDefined();
    const weak = await h.call('POST', '/auth/signup', { body: { email: 'weak@example.com', fullName: 'X Y', password: 'password123' } });
    expect(weak.status).toBe(400);
    expect(weak.body.error.fields.password).toBeDefined();
  });

  it('validates input with field messages', async () => {
    const r = await h.call('POST', '/auth/signup', { body: { email: 'nope', fullName: 'A', password: 'short' } });
    expect(r.status).toBe(400);
    expect(Object.keys(r.body.error.fields).sort()).toEqual(['email', 'fullName', 'password']);
  });

  it('verifies the email with the emailed token, once', async () => {
    const token = h.tokenFrom(h.lastLink('ayesha@example.com'));
    expect((await h.call('POST', '/auth/verify-email', { body: { token } })).status).toBe(200);
    expect((await h.call('POST', '/auth/verify-email', { body: { token } })).body.error.code).toBe('TOKEN_INVALID');
    const login = await h.call('POST', '/auth/login', { body: { email: 'ayesha@example.com', password: 'a long good password' } });
    expect(login.body.user.emailVerified).toBe(true);
  });
});

describe('FR-1.6 sign in, refresh rotation and lockout', () => {
  it('locks an email+IP pair after 5 failed attempts', async () => {
    await h.signup('lock@example.com');
    for (let i = 0; i < 5; i++) {
      const r = await h.call('POST', '/auth/login', { body: { email: 'lock@example.com', password: 'wrong password!' } });
      expect(r.status).toBe(401);
    }
    const locked = await h.call('POST', '/auth/login', { body: { email: 'lock@example.com', password: 'correct horse battery' } });
    expect(locked.status).toBe(429);
  });

  it('rotates the refresh token, tolerates a two-tab race and revokes on real reuse', async () => {
    const s = await h.signup('rotate@example.com');
    const first = await h.call('POST', '/auth/refresh', { cookie: s.cookie });
    expect(first.status).toBe(200);
    expect(first.cookie).toBeDefined();
    expect(first.cookie).not.toBe(s.cookie);

    // Old cookie again within 10 s → a race, not theft.
    const race = await h.call('POST', '/auth/refresh', { cookie: s.cookie });
    expect(race.status).toBe(409);
    expect(race.body.error.code).toBe('REFRESH_RACE');

    // Pretend the rotation happened a minute ago, then replay the old token → session revoked.
    await h.deps.db.update(authSessions).set({ rotatedAt: new Date(Date.now() - 60_000) }).where(eq(authSessions.prevTokenHash, authSessions.prevTokenHash));
    const reuse = await h.call('POST', '/auth/refresh', { cookie: s.cookie });
    expect(reuse.status).toBe(401);
    const afterTheft = await h.call('POST', '/auth/refresh', { cookie: first.cookie });
    expect(afterTheft.status).toBe(401);
    expect((await h.call('GET', '/me', { token: first.body.accessToken })).status).toBe(401);
  });

  it('logout revokes the session and its access token immediately', async () => {
    const s = await h.signup('logout@example.com');
    expect((await h.call('GET', '/me', { token: s.token })).status).toBe(200);
    expect((await h.call('POST', '/auth/logout', { cookie: s.cookie })).status).toBe(200);
    expect((await h.call('GET', '/me', { token: s.token })).status).toBe(401);
    expect((await h.call('POST', '/auth/refresh', { cookie: s.cookie })).status).toBe(401);
  });

  it('rejects a missing or forged access token', async () => {
    expect((await h.call('GET', '/me')).status).toBe(401);
    expect((await h.call('GET', '/me', { token: 'not.a.jwt' })).status).toBe(401);
  });
});

describe('FR-1.7 password reset', () => {
  it('does not reveal whether an email exists', async () => {
    const r = await h.call('POST', '/auth/forgot-password', { body: { email: 'nobody@example.com' } });
    expect(r.status).toBe(200);
  });

  it('resets the password and signs out every session', async () => {
    const s = await h.signup('reset@example.com');
    await h.call('POST', '/auth/forgot-password', { body: { email: 'reset@example.com' } });
    const token = h.tokenFrom(h.lastLink('reset@example.com'));
    const r = await h.call('POST', '/auth/reset-password', { body: { token, password: 'brand new passphrase' } });
    expect(r.status).toBe(200);
    expect((await h.call('GET', '/me', { token: s.token })).status).toBe(401);
    const login = await h.call('POST', '/auth/login', { body: { email: 'reset@example.com', password: 'brand new passphrase' } });
    expect(login.status).toBe(200);
    expect((await h.call('POST', '/auth/reset-password', { body: { token, password: 'another passphrase!' } })).status).toBe(400);
  });
});

describe('FR-1.8 devices and sessions', () => {
  it('lists sessions, marks the current one, and signs out the others', async () => {
    const a = await h.signup('devices@example.com');
    const b = await h.call('POST', '/auth/login', { body: { email: 'devices@example.com', password: 'correct horse battery' } });
    const list = await h.call('GET', '/me/sessions', { token: a.token });
    expect(list.body.sessions).toHaveLength(2);
    expect(list.body.sessions.filter((s: any) => s.current)).toHaveLength(1);

    const r = await h.call('POST', '/me/sessions/revoke-others', { token: a.token });
    expect(r.body.revoked).toBe(1);
    expect((await h.call('GET', '/me', { token: b.body.accessToken })).status).toBe(401);
    expect((await h.call('GET', '/me', { token: a.token })).status).toBe(200);
  });
});

describe('Keep me signed in', () => {
  const cookieHeader = async (res: Response) => res.headers.get('set-cookie') ?? '';
  it('unticked → refresh cookie has no Max-Age (browser-session) and stays that way after rotation', async () => {
    await h.signup('remember@example.com');
    const login = await h.app.request('/api/v1/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'remember@example.com', password: 'correct horse battery', remember: false }),
    });
    const set = await cookieHeader(login);
    expect(set).toMatch(/muster_rt=/);
    expect(set).not.toMatch(/Max-Age/i);
    const cookie = /muster_rt=[^;]+/.exec(set)![0];
    const refreshed = await h.app.request('/api/v1/auth/refresh', { method: 'POST', headers: { cookie } });
    expect(refreshed.status).toBe(200);
    expect(await cookieHeader(refreshed)).not.toMatch(/Max-Age/i);
  });

  it('ticked (default) → persistent 30-day cookie', async () => {
    const r = await h.app.request('/api/v1/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'remember@example.com', password: 'correct horse battery' }),
    });
    expect(await cookieHeader(r)).toMatch(/Max-Age=2592000/);
  });
});
