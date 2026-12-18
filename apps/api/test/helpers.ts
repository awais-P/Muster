import { createApp } from '../src/app';
import { createLimits, type Deps } from '../src/context';
import { openDatabase } from '../src/db/client';
import { loadConfig } from '../src/env';
import { memoryMailer } from '../src/lib/mailer';
import { Hub } from '../src/realtime/hub';

export async function setup() {
  const database = openDatabase('memory://');
  await database.migrate();
  const deps: Deps = {
    db: database.db,
    config: { ...loadConfig({ NODE_ENV: 'test' }), appUrl: 'http://app.test' },
    mailer: memoryMailer({ log: false }),
    revokedSessions: new Set(),
    limits: createLimits(),
    hub: new Hub(),
  };
  const app = createApp(deps);

  /** Minimal client: JSON in/out, optional bearer token and refresh cookie. */
  async function call(method: string, path: string, opts: { body?: unknown; token?: string; cookie?: string } = {}) {
    const headers: Record<string, string> = {};
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    if (opts.cookie) headers.cookie = opts.cookie;
    const res = await app.request(`/api/v1${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    const setCookie = res.headers.get('set-cookie') ?? '';
    const match = /muster_rt=([^;]*)/.exec(setCookie);
    const text = await res.text();
    return {
      status: res.status,
      body: (text ? JSON.parse(text) : null) as any,
      cookie: match ? (match[1] ? `muster_rt=${match[1]}` : '') : undefined,
    };
  }

  const lastLink = (to: string) => deps.mailer.recent!().find((m) => m.to === to)?.link ?? '';
  const tokenFrom = (link: string) => link.split(/token=|\/invite\//).pop()!;

  async function signup(email: string, fullName = 'Test User', password = 'correct horse battery') {
    const r = await call('POST', '/auth/signup', { body: { email, fullName, password } });
    if (r.status !== 201) throw new Error(`signup failed: ${JSON.stringify(r.body)}`);
    return { token: r.body.accessToken as string, cookie: r.cookie!, user: r.body.user };
  }

  return { app, deps, call, signup, lastLink, tokenFrom, close: () => database.close() };
}

export type Harness = Awaited<ReturnType<typeof setup>>;
