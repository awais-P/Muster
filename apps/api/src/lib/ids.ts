import { uuidv7 } from 'uuidv7';

/** Time-ordered UUID v7: fast inserts, compact indexes, knowable before insert. */
export const newId = (): string => uuidv7();
