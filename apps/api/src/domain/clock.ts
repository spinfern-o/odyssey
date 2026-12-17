export type Clock = () => Date;

/** Expiry is inclusive: at exactly expiresAt the thing is already expired. */
export const isExpired = (expiresAt: Date, now: Date): boolean => now.getTime() >= expiresAt.getTime();
