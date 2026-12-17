let token: string | null = null;

export function setToken(next: string | null): void {
  token = next;
}

// Pass to a generated client call as its RequestInit options.
export function authInit(): RequestInit {
  return token === null ? {} : { headers: { Authorization: `Bearer ${token}` } };
}
