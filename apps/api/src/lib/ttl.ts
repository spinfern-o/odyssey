// Leaf module: db/seed.ts and domain/quotes.ts both need the quote lifetime, and db/ must not import domain/.
export const QUOTE_TTL_MS = 15 * 60_000;
