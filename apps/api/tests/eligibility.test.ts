import { expect, test } from 'vitest';
import { computeTotals } from '../src/domain/pricing';
import { evaluate, type CartLine } from '../src/domain/eligibility';
import { isOpenAt } from '../src/domain/hours';
import type { DayWindow, Settings } from '../src/domain/schemas';
import { MAX_QUANTITY } from '../src/lib/cart-limits';
import { OPEN_INSTANT } from './helpers';

const AMS = 'Europe/Amsterdam';
const LON = 'Europe/London';
const h: DayWindow[] = [
  ...[0, 1, 2, 3, 4].map((weekday) => ({ weekday, opensMin: 660, closesMin: 1320 })),
  ...[5, 6].map((weekday) => ({ weekday, opensMin: 1020, closesMin: 120 })),
];
const sakuraHours: DayWindow[] = [2, 3, 4, 5, 6, 0].map((weekday) => ({ weekday, opensMin: 660, closesMin: 1260 }));

const harbor: Settings = {
  acceptingOrders: true,
  pickupEnabled: true,
  deliveryEnabled: true,
  timezone: AMS,
  prepMinutes: 20,
  pickupMinCents: 0,
  deliveryMinCents: 1500,
  deliveryFeeCents: 250,
  autoAccept: false,
  hours: h,
  version: 1,
};
const now = new Date(OPEN_INSTANT);
const pizza = { priceCents: 1100, available: true };
const line = (menuItemId: string, quantity: number, ...rest: [item?: CartLine['item']]): CartLine => ({
  menuItemId,
  quantity,
  item: rest.length > 0 ? rest[0] : pizza,
});

test('friday 23:30 Amsterdam is open', () => { expect(isOpenAt(h, AMS, new Date('2026-03-27T22:30:00Z'))).toBe(true); });
test('friday overnight carries into saturday 01:00', () => { expect(isOpenAt(h, AMS, new Date('2026-03-28T00:00:00Z'))).toBe(true); });
test('window end is exclusive at 02:00', () => { expect(isOpenAt(h, AMS, new Date('2026-03-28T01:00:00Z'))).toBe(false); });
test('window start is inclusive at 17:00', () => { expect(isOpenAt(h, AMS, new Date('2026-03-28T16:00:00Z'))).toBe(true); });
test('DST night: saturday window open at 01:59 local', () => { expect(isOpenAt(h, AMS, new Date('2026-03-29T00:59:00Z'))).toBe(true); });
test('DST night: closed at 03:00 local', () => { expect(isOpenAt(h, AMS, new Date('2026-03-29T01:00:00Z'))).toBe(false); });
test('DST day uses summer offset', () => {
  expect(isOpenAt(h, AMS, new Date('2026-03-29T09:30:00Z'))).toBe(true);
  expect(isOpenAt(h, AMS, new Date('2026-03-29T08:50:00Z'))).toBe(false);
});
test('autumn DST uses winter offset', () => {
  expect(isOpenAt(h, AMS, new Date('2026-10-25T20:30:00Z'))).toBe(true);
  expect(isOpenAt(h, AMS, new Date('2026-10-25T21:30:00Z'))).toBe(false);
});
test('missing row means closed (sakura monday)', () => { expect(isOpenAt(sakuraHours, LON, new Date('2026-03-30T12:00:00Z'))).toBe(false); });

test('prep time pushes fulfillment past close', () => {
  const reasons = evaluate({ settings: harbor, mode: 'pickup', now: new Date('2026-03-26T20:45:00Z') });
  expect(reasons.map((r) => r.code)).toContain('CLOSED_AT_FULFILLMENT');
});

test('collects every applicable reason', () => {
  const reasons = evaluate({
    settings: { ...harbor, acceptingOrders: false, deliveryEnabled: false },
    mode: 'delivery',
    now,
    cart: [line('calzone', 1, { priceCents: 900, available: false }), line('pizza', 1, { priceCents: 300, available: true })],
  });
  expect(reasons.map((r) => r.code).sort()).toEqual(['BELOW_MINIMUM', 'ITEM_UNAVAILABLE', 'MODE_DISABLED', 'ORDERING_DISABLED']);
});

test('quantity must be an integer from 1 to MAX_QUANTITY', () => {
  for (const quantity of [0, MAX_QUANTITY + 1, 1.5]) {
    const reasons = evaluate({ settings: harbor, mode: 'pickup', now, cart: [line('pizza', quantity)] });
    expect(reasons).toContainEqual(expect.objectContaining({ code: 'INVALID_QUANTITY', menuItemId: 'pizza' }));
  }
});

test('unknown item', () => {
  const reasons = evaluate({ settings: harbor, mode: 'pickup', now, cart: [line('ghost', 1, undefined)] });
  expect(reasons).toContainEqual(expect.objectContaining({ code: 'ITEM_NOT_FOUND', menuItemId: 'ghost' }));
});

test('minimum compares subtotal, not total', () => {
  const reasons = evaluate({
    settings: harbor,
    mode: 'delivery',
    now,
    cart: [line('a', 1, { priceCents: 1300, available: true })],
  });
  expect(reasons).toEqual([{ code: 'BELOW_MINIMUM', requiredCents: 1500, subtotalCents: 1300 }]);
});

test('pickup has no fee, delivery adds fee', () => {
  const lines = [{ unitPriceCents: 1100, quantity: 2 }];
  expect(computeTotals('pickup', lines, harbor)).toEqual({ subtotalCents: 2200, feeCents: 0, totalCents: 2200 });
  expect(computeTotals('delivery', lines, harbor)).toEqual({ subtotalCents: 2200, feeCents: 250, totalCents: 2450 });
});

test('eligible delivery cart has no reasons', () => { expect(evaluate({ settings: harbor, mode: 'delivery', now, cart: [line('pizza', 2)] })).toEqual([]); });

test('closesMin 1440 is open at 23:59 and closed at 00:00 next day, with no carry', () => {
  const thu: DayWindow[] = [{ weekday: 4, opensMin: 660, closesMin: 1440 }];
  expect(isOpenAt(thu, AMS, new Date('2026-03-26T22:59:00Z'))).toBe(true);
  expect(isOpenAt(thu, AMS, new Date('2026-03-26T23:00:00Z'))).toBe(false);
});

test('0-1440 window is open at 00:00 and 23:59 local', () => {
  const all: DayWindow[] = [{ weekday: 4, opensMin: 0, closesMin: 1440 }];
  expect(isOpenAt(all, AMS, new Date('2026-03-25T23:00:00Z'))).toBe(true);
  expect(isOpenAt(all, AMS, new Date('2026-03-26T22:59:00Z'))).toBe(true);
});

test('cart with only an unavailable line gets no BELOW_MINIMUM', () => {
  const reasons = evaluate({
    settings: harbor,
    mode: 'delivery',
    now,
    cart: [line('calzone', 1, { priceCents: 900, available: false })],
  });
  expect(reasons).toEqual([{ code: 'ITEM_UNAVAILABLE', menuItemId: 'calzone' }]);
});

test('an overnight window does not open the early hours of its own day', () => {
  // Friday's window is 17:00-02:00; Thursday's ends at 22:00. Friday 01:00 local is therefore closed.
  const fridayOneAm = new Date('2026-03-27T00:00:00Z'); // Amsterdam is on CET until 29 March
  expect(isOpenAt(h, AMS, fridayOneAm)).toBe(false);
  // Saturday 01:00 is still Friday's window carried past midnight.
  expect(isOpenAt(h, AMS, new Date('2026-03-28T00:00:00Z'))).toBe(true);
});
