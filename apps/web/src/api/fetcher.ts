// The only hand-written transport code in web. No entity types live here.
let token: string | null = null;

export function setToken(next: string | null): void {
  token = next;
}

const rawBase: unknown = import.meta.env['VITE_API_URL'];
const BASE_URL = typeof rawBase === 'string' ? rawBase : 'http://localhost:8787';

export async function fetcher<T>(url: string, init: RequestInit): Promise<T> {
  const headers = new Headers(init.headers);
  if (token !== null) headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(`${BASE_URL}${url}`, { ...init, headers });
  const text = await res.text();
  const data: unknown = text === '' ? undefined : await new Response(text).json();
  const result: unknown = { data, status: res.status, headers: res.headers };
  // Orval supplies T (the generated response union) from the OpenAPI spec; this boundary cannot
  // be checked generically. It is the single permitted assertion in the repo.
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  return result as T;
}
