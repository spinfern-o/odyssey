import { useCallback, useEffect, useState, type SyntheticEvent } from 'react';
import { authInit } from './api/auth';
import { failureOfEnvelope, failureOfThrown, type Failure } from './api/failure';
import { clockToMinutes, formatMoney, minutesToClock, weekdayName } from './format';
import { ErrorEnvelopeErrorCode, type Settings as SettingsData, type SettingsPatchCommandPatchHoursItem } from './generated/model';
import { getSettings, patchSettings } from './generated/api';
import { ErrorBox, Field } from './ui';

const BOOLS = [
  ['acceptingOrders', 'Accepting orders'],
  ['pickupEnabled', 'Pickup enabled'],
  ['deliveryEnabled', 'Delivery enabled'],
  ['autoAccept', 'Auto-accept orders'],
] as const satisfies readonly (readonly [keyof SettingsData, string])[];

const NUMBERS = [
  ['prepMinutes', 'Prep time (minutes)', false],
  ['pickupMinCents', 'Pickup minimum (cents)', true],
  ['deliveryMinCents', 'Delivery minimum (cents)', true],
  ['deliveryFeeCents', 'Delivery fee (cents)', true],
] as const satisfies readonly (readonly [keyof SettingsData, string, boolean])[];

interface DayDraft {
  open: boolean;
  from: string;
  to: string;
}

interface Draft {
  bools: Record<(typeof BOOLS)[number][0], boolean>;
  numbers: Record<(typeof NUMBERS)[number][0], string>;
  timezone: string;
  days: DayDraft[];
}

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

function toDraft(s: SettingsData): Draft {
  return {
    bools: { acceptingOrders: s.acceptingOrders, pickupEnabled: s.pickupEnabled, deliveryEnabled: s.deliveryEnabled, autoAccept: s.autoAccept },
    numbers: {
      prepMinutes: String(s.prepMinutes),
      pickupMinCents: String(s.pickupMinCents),
      deliveryMinCents: String(s.deliveryMinCents),
      deliveryFeeCents: String(s.deliveryFeeCents),
    },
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

  const load = useCallback(async () => {
    setFailure(null);
    try {
      const res = await getSettings(authInit());
      if (res.status === 200) {
        setLoaded(res.data);
        setDraft(toDraft(res.data));
      } else setFailure(failureOfEnvelope(res.data));
    } catch (e) {
      setFailure(failureOfThrown(e));
    }
  }, []);

  useEffect(() => {
    void load();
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
    const { prepMinutes, pickupMinCents, deliveryMinCents, deliveryFeeCents } = draft.numbers;
    setBusy(true);
    setFailure(null);
    setSaved(null);
    try {
      const res = await patchSettings(
        {
          expectedVersion: loaded.version,
          patch: {
            ...draft.bools,
            timezone: draft.timezone,
            prepMinutes: Number(prepMinutes),
            pickupMinCents: Number(pickupMinCents),
            deliveryMinCents: Number(deliveryMinCents),
            deliveryFeeCents: Number(deliveryFeeCents),
            hours,
          },
        },
        authInit(),
      );
      if (res.status === 200) {
        setSaved(`Saved. Version ${String(res.data.version)}, changed: ${res.data.changed.join(', ') || 'nothing'}`);
        await load();
      } else setFailure(failureOfEnvelope(res.data));
    } catch (err) {
      setFailure(failureOfThrown(err));
    } finally {
      setBusy(false);
    }
  }

  if (draft === null || loaded === null) return failure === null ? <p className="muted">Loading settings</p> : <ErrorBox failure={failure} onReload={() => void load()} />;

  return (
    <form onSubmit={(e) => void save(e)} className="stack">
      <div className="row between">
        <h2>Settings</h2>
        <span className="muted">version {loaded.version}</span>
      </div>
      <fieldset className="grid">
        <legend>Service</legend>
        {BOOLS.map(([key, label]) => (
          <label key={key} className="check">
            <input type="checkbox" checked={draft.bools[key]} onChange={(e) => { setDraft({ ...draft, bools: { ...draft.bools, [key]: e.target.checked } }); }} />
            {label}
          </label>
        ))}
      </fieldset>
      <fieldset className="grid">
        <legend>Timing and pricing</legend>
        <Field label="Timezone">
          <input value={draft.timezone} onChange={(e) => { setDraft({ ...draft, timezone: e.target.value }); }} />
        </Field>
        {NUMBERS.map(([key, label, money]) => (
          <Field key={key} label={label}>
            <input
              type="number"
              min={0}
              step={1}
              inputMode="numeric"
              value={draft.numbers[key]}
              onChange={(e) => { setDraft({ ...draft, numbers: { ...draft.numbers, [key]: e.target.value } }); }}
            />
            {money && <span className="hint num">{Number.isFinite(Number(draft.numbers[key])) ? formatMoney(Number(draft.numbers[key])) : ''}</span>}
          </Field>
        ))}
      </fieldset>
      <fieldset>
        <legend>Weekly hours</legend>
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
        <button type="button" onClick={() => void load()} disabled={busy}>
          Discard and reload
        </button>
      </div>
      <div aria-live="polite">{saved !== null && <div className="notice notice-ok">{saved}</div>}</div>
      {failure !== null && <ErrorBox failure={failure} onReload={() => void load()} />}
    </form>
  );
}
