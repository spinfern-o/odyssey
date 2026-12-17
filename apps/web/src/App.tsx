import { useState } from 'react';
import { setToken } from './api/auth';
import { Assistant } from './Assistant';
import { pick } from './format';
import { Orders } from './Orders';
import { Settings } from './Settings';
import { DEMO_TENANTS } from './tokens';

const TABS = { Settings, Orders, Assistant } as const;
type TabName = keyof typeof TABS;
const TAB_NAMES = Object.keys(TABS).filter((k): k is TabName => k in TABS);

export function App() {
  const [tenant, setTenant] = useState<(typeof DEMO_TENANTS)[number]>(() => {
    const first = DEMO_TENANTS[0];
    setToken(first.token); // idempotent, safe under StrictMode double-invoke
    return first;
  });
  const [tab, setTab] = useState<TabName>('Settings');

  return (
    <>
      <header className="bar">
        <h1>Ody operator</h1>
        <nav aria-label="Sections">
          {TAB_NAMES.map((name) => (
            <button key={name} type="button" className="tab" aria-current={tab === name ? 'page' : undefined} onClick={() => { setTab(name); }}>
              {name}
            </button>
          ))}
        </nav>
        <label className="field inline">
          <span>Restaurant</span>
          <select
            value={tenant.label}
            onChange={(e) => {
              const label = pick(DEMO_TENANTS.map((t) => t.label), e.target.value);
              const next = DEMO_TENANTS.find((t) => t.label === label);
              if (next !== undefined) {
                setToken(next.token);
                setTenant(next);
              }
            }}
          >
            {DEMO_TENANTS.map((t) => (
              <option key={t.label}>{t.label}</option>
            ))}
          </select>
        </label>
      </header>
      <main>
        {TAB_NAMES.map((name) => {
          const Panel = TABS[name];
          return (
            <section key={`${tenant.label}:${name}`} hidden={tab !== name} aria-label={name}>
              <Panel />
            </section>
          );
        })}
      </main>
    </>
  );
}
