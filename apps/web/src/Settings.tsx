import { useCallback, useEffect, useState, type SyntheticEvent } from 'react';
import { authInit } from './api/auth';
import { failureOfEnvelope, failureOfThrown, type Failure } from './api/failure';
import { clockToMinutes, formatMoney, minutesToClock, weekdayName } from './format';
import { ErrorEnvelopeErrorCode, type Settings as SettingsData, type SettingsPatchCommandPatch, type SettingsPatchCommandPatchHoursItem } from './generated/model';
import { getSettings, patchSettings } from './generated/api';
import { ErrorBox, Field } from './ui';

type Patch = SettingsPatchCommandPatch;
type KeysOfType<V> = { [K in keyof Patch]-?: NonNullable<Patch[K]> extends V ? K : never }[keyof Patch];
type BoolKey = KeysOfType<boolean>;
type NumKey = KeysOfType<number>;

// Labels match apps/api/src/domain/propose.ts LABELS so the form and the proposal previews read the same.
// A Record over the generated patch keys: a setting the API adds fails typecheck here until it has a field.
const BOOLS: Record<BoolKey, string> = {
  acceptingOrders: 'Accepting orders',
  pickupEnabled: 'Pickup',
  deliveryEnabled: 'Delivery',
  autoAccept: 'Auto-accept',
};
const NUMBERS: Record<NumKey, { label: string; money: boolean }> = {
  prepMinutes: { label: 'Prep time (minutes)', money: false },
  pickupMinCents: { label: 'Pickup minimum', money: true },
  deliveryMinCents: { label: 'Delivery minimum', money: true },
  deliveryFeeCents: { label: 'Delivery fee', money: true },
};
const isBoolKey = (k: string): k is BoolKey => k in BOOLS;
const isNumKey = (k: string): k is NumKey => k in NUMBERS;
const BOOL_KEYS = Object.keys(BOOLS).filter(isBoolKey);
const NUM_KEYS = Object.keys(NUMBERS).filter(isNumKey);

interface DayDraft {
  open: boolean;
  from: string;
  to: string;
}

interface Draft {
  bools: ReadonlyMap<BoolKey, boolean>;
  numbers: ReadonlyMap<NumKey, string>;
  timezone: string;
  days: DayDraft[];
}

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

function toDraft(s: SettingsData): Draft {
  return {
    bools: new Map(BOOL_KEYS.map((k) => [k, s[k]])),
    numbers: new Map(NUM_KEYS.map((k) => [k, String(s[k])])),
    timezone: s.timezone,
    days: WEEKDAYS.map((weekday) => {
      const h = s.hours.find((x) => x.weekday === weekday);
      return h === undefined ? { open: false, from: '09:00', to: '17:00' } : { open: true, from: minutesToClock(h.opensMin), to: minutesToClock(h.closesMin) };
    }),
  };
}

export function Settings() {
  const [loaded, setLoaded] = useState<SettingsData | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (init: RequestInit) => {
    setFailure(null);
    try {
      const res = await getSettings(init);
      if (res.status === 200) {
        setLoaded(res.data);
        setDraft(toDraft(res.data));
      } else setFailure(failureOfEnvelope(res.data));
    } catch {
      setFailure(failureOfThrown());
    }
  }, []);

  useEffect(() => {
    void load(authInit());
  }, [load]);

  async function save(e: SyntheticEvent) {
    e.preventDefault();
    if (loaded === null || draft === null) return;
    const hours: SettingsPatchCommandPatchHoursItem[] = [];
    for (const [weekday, day] of draft.days.entries()) {
      if (!day.open) continue;
      const opensMin = clockToMinutes(day.from);
      const closesMin = clockToMinutes(day.to);
      if (opensMin === null || closesMin === null) {
        setFailure({ code: ErrorEnvelopeErrorCode.VALIDATION_FAILED, message: `${weekdayName(weekday)}: use HH:MM` });
        return;
      }
      hours.push({ weekday, opensMin, closesMin });
    }
    const patch: Patch = { timezone: draft.timezone, hours };
    for (const k of BOOL_KEYS) patch[k] = draft.bools.get(k) ?? false;
    for (const k of NUM_KEYS) {
      const text = (draft.numbers.get(k) ?? '').trim();
      const n = Number(text);
      if (text === '' || !Number.isInteger(n) || n < 0) {
        setFailure({ code: ErrorEnvelopeErrorCode.VALIDATION_FAILED, message: `${NUMBERS[k].label}: enter a whole number, 0 or more` });
        return;
      }
      patch[k] = n;
    }
    const init = authInit(); // one token per handler: a tenant switch mid-flight must not re-aim the reload
    setBusy(true);
    setFailure(null);
    setSaved(null);
    try {
      const res = await patchSettings({ expectedVersion: loaded.version, patch }, init);
      if (res.status === 200) {
        setSaved(`Saved. Version ${String(res.data.version)}, changed: ${res.data.changed.join(', ') || 'nothing'}`);
        await load(init);
      } else setFailure(failureOfEnvelope(res.data));
    } catch {
      setFailure(failureOfThrown());
    } finally {
      setBusy(false);
    }
  }

  if (draft === null || loaded === null) return failure === null ? <p className="muted">Loading settings</p> : <ErrorBox failure={failure} onReload={() => void load(authInit())} />;

  return (
    <form onSubmit={(e) => void save(e)} className="stack">
      <div className="row between">
        <h2>Settings</h2>
        <span className="muted">version {loaded.version}</span>
      </div>
      <fieldset className="grid">
        <legend>Service</legend>
        {BOOL_KEYS.map((key) => (
          <label key={key} className="check">
            <input type="checkbox" checked={draft.bools.get(key) ?? false} onChange={(e) => { setDraft({ ...draft, bools: new Map(draft.bools).set(key, e.target.checked) }); }} />
            {BOOLS[key]}
          </label>
        ))}
      </fieldset>
      <fieldset className="grid">
        <legend>Timing and pricing</legend>
        <Field label="Timezone">
          <input value={draft.timezone} onChange={(e) => { setDraft({ ...draft, timezone: e.target.value }); }} />
        </Field>
        {NUM_KEYS.map((key) => {
          const text = draft.numbers.get(key) ?? '';
          const n = Number(text);
          return (
            <Field key={key} label={NUMBERS[key].label}>
              <input type="number" min={0} step={1} inputMode="numeric" value={text} onChange={(e) => { setDraft({ ...draft, numbers: new Map(draft.numbers).set(key, e.target.value) }); }} />
              {NUMBERS[key].money && <span className="hint num">{text.trim() !== '' && Number.isFinite(n) ? `${formatMoney(n)} (cents)` : 'cents'}</span>}
            </Field>
          );
        })}
      </fieldset>
      <fieldset>
        <legend>Opening hours</legend>
        <div className="hours">
          {draft.days.map((day, weekday) => (
            <div key={weekday} className="row">
              <label className="check day">
                <input type="checkbox" checked={day.open} onChange={(e) => { setDraft({ ...draft, days: draft.days.map((d, i) => (i === weekday ? { ...d, open: e.target.checked } : d)) }); }} />
                {weekdayName(weekday)}
              </label>
              <input aria-label={`${weekdayName(weekday)} opens`} className="time" value={day.from} disabled={!day.open} onChange={(e) => { setDraft({ ...draft, days: draft.days.map((d, i) => (i === weekday ? { ...d, from: e.target.value } : d)) }); }} />
              <span aria-hidden="true">to</span>
              <input aria-label={`${weekdayName(weekday)} closes`} className="time" value={day.to} disabled={!day.open} onChange={(e) => { setDraft({ ...draft, days: draft.days.map((d, i) => (i === weekday ? { ...d, to: e.target.value } : d)) }); }} />
            </div>
          ))}
        </div>
      </fieldset>
      <div className="row">
        <button type="submit" className="primary" disabled={busy}>
          Save settings
        </button>
        <button type="button" onClick={() => void load(authInit())} disabled={busy}>
          Discard and reload
        </button>
      </div>
      <div aria-live="polite">{saved !== null && <div className="notice notice-ok">{saved}</div>}</div>
      {failure !== null && <ErrorBox failure={failure} onReload={() => void load(authInit())} />}
    </form>
  );
}
