export type Config = {
  env: 'development' | 'test' | 'production';
  port: number;
  appUrl: string;
  databaseUrl: string;
  jwtSecret: string;
  trustProxy: boolean;
  secureCookies: boolean;
};

const DEV_SECRET = 'dev-only-secret-change-me-dev-only-secret-change-me';

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mode = (env.NODE_ENV === 'production' ? 'production' : env.NODE_ENV === 'test' ? 'test' : 'development') as Config['env'];
  const jwtSecret = env.JWT_SECRET || '';
  if (mode === 'production' && jwtSecret.length < 32) throw new Error('JWT_SECRET must be set (32+ characters) in production');
  const appUrl = env.APP_URL || 'http://localhost:5173';
  return {
    env: mode,
    port: Number(env.PORT) || 8787,
    appUrl,
    databaseUrl: env.DATABASE_URL || '',
    jwtSecret: jwtSecret || DEV_SECRET,
    trustProxy: env.TRUST_PROXY === 'true',
    secureCookies: appUrl.startsWith('https://'),
  };
}
