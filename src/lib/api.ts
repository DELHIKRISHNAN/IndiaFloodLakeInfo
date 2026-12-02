// In-memory admin Bearer token (never persisted to localStorage/sessionStorage)
let adminBearerToken: string | null = null;

export function setAdminToken(token: string | null): void {
  adminBearerToken = token;
}

export function getAdminToken(): string | null {
  return adminBearerToken;
}

async function handleResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let parsed: unknown = {};
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: text };
    }
  }
  if (!res.ok) {
    const errMsg =
      typeof parsed === 'object' && parsed !== null && 'error' in parsed
        ? String((parsed as { error: unknown }).error)
        : `Request failed with status ${res.status}`;
    const err = new Error(errMsg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return parsed as T;
}

export async function apiGet<T>(path: string, params?: Record<string, string | undefined>): Promise<T> {
  const url = new URL(path, window.location.origin);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') {
        url.searchParams.set(k, v);
      }
    }
  }
  const headers: Record<string, string> = {};
  if (adminBearerToken) {
    headers['Authorization'] = `Bearer ${adminBearerToken}`;
  }
  const res = await fetch(url.toString(), { headers });
  return handleResponse<T>(res);
}

export async function apiPost<T>(path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (adminBearerToken) {
    headers['Authorization'] = `Bearer ${adminBearerToken}`;
  }
  const res = await fetch(path, {
    method: 'POST',
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return handleResponse<T>(res);
}

export async function apiUpload<T>(path: string, formData: FormData): Promise<T> {
  const headers: Record<string, string> = {};
  if (adminBearerToken) {
    headers['Authorization'] = `Bearer ${adminBearerToken}`;
  }
  const res = await fetch(path, {
    method: 'POST',
    headers,
    body: formData,
  });
  return handleResponse<T>(res);
}
