// The only place demo bearer tokens live. They are the API's seeded tenants; the UI shows labels only.
export const DEMO_TENANTS = [
  { label: 'Harbor', token: 'demo-harbor' },
  { label: 'Sakura', token: 'demo-sakura' },
] as const;
