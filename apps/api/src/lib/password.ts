import { hash, verify } from '@node-rs/argon2';

// Argon2id with OWASP-recommended parameters (19 MiB, 2 iterations).
const OPTS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (password: string) => hash(password, OPTS);
export const verifyPassword = (hashed: string, password: string) => verify(hashed, password).catch(() => false);

/** A pre-computed hash so failed logins for unknown emails take the same time as real ones. */
let dummyHash: Promise<string> | undefined;
export const dummyVerify = async (password: string) => verifyPassword(await (dummyHash ??= hashPassword('muster-timing-guard')), password);

// Most common leaked passwords (subset of public breach lists). Rejected at sign-up and reset.
const COMMON = new Set([
  '12345678', '123456789', '1234567890', 'password', 'password1', 'password123', 'qwerty123', 'qwertyuiop', '11111111',
  '00000000', '12341234', '87654321', 'iloveyou', 'abc12345', 'abcd1234', 'admin123', 'welcome1', 'letmein1', 'football',
  'baseball', 'sunshine', 'princess', 'superman', 'trustno1', 'passw0rd', 'p@ssw0rd', 'pakistan', 'pakistan123',
  'qwerty12', '1q2w3e4r', '1qaz2wsx', 'zaq12wsx', 'asdfghjkl', 'computer', 'internet', 'whatever', 'starwars', 'dragon12',
  'michael1', 'charlie1', 'jennifer', 'monkey12', 'master12', 'shadow12', '123123123', '111111111', 'aaaaaaaa', 'q1w2e3r4',
  'muster123', 'changeme', 'default1', 'test1234', 'secret12', 'login123', 'hello123', 'freedom1', 'samsung1', 'google123',
]);
export const isCommonPassword = (password: string) => COMMON.has(password.toLowerCase());
