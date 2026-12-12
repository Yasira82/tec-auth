import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

beforeEach(() => {
  vi.resetModules();
  mockFetch.mockReset();
  // Reset cookie
  Object.defineProperty(document, 'cookie', {
    get: () => 'tec_csrf=csrf-test',
    configurable: true,
  });
});

afterEach(() => vi.clearAllMocks());

describe('refreshAccessToken', () => {
  it('returns new token on success', async () => {
    mockFetch.mockResolvedValueOnce({
      ok:   true,
      json: async () => ({ token: 'new-access-token' }),
    });
    const { refreshAccessToken } = await import('../client/refresh');
    const token = await refreshAccessToken();
    expect(token).toBe('new-access-token');
  });

  it('returns null on refresh failure', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, json: async () => ({}) });
    const { refreshAccessToken } = await import('../client/refresh');
    const token = await refreshAccessToken();
    expect(token).toBeNull();
  });

  // C-5 (tec-core-backend REFRESH_ROTATION_DESIGN.md §5.3): sign out on a REFUSED refresh only.
  it('calls logoutFn when the refresh is refused (401)', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) });
    const logoutFn = vi.fn().mockResolvedValue(undefined);
    const { refreshAccessToken } = await import('../client/refresh');
    await refreshAccessToken(logoutFn);
    expect(logoutFn).toHaveBeenCalledTimes(1);
  });

  // 403 included on purpose: the rule is 401 ONLY, not «any refusal-looking status».
  for (const status of [403, 503, 500, 502, 429, 404]) {
    it(`does NOT call logoutFn on ${status} — only a 401 signs out`, async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status, json: async () => ({}) });
      const logoutFn = vi.fn().mockResolvedValue(undefined);
      const { refreshAccessToken } = await import('../client/refresh');
      expect(await refreshAccessToken(logoutFn)).toBeNull();
      expect(logoutFn).not.toHaveBeenCalled();
    });
  }

  it('returns null on network error', async () => {
    mockFetch.mockRejectedValueOnce(new Error('Network error'));
    const { refreshAccessToken } = await import('../client/refresh');
    const token = await refreshAccessToken();
    expect(token).toBeNull();
  });

  it('does NOT call logoutFn on a network error — not a refusal', async () => {
    mockFetch.mockRejectedValueOnce(new Error('Network'));
    const logoutFn = vi.fn().mockResolvedValue(undefined);
    const { refreshAccessToken } = await import('../client/refresh');
    await refreshAccessToken(logoutFn);
    expect(logoutFn).not.toHaveBeenCalled();
  });
});

describe('fetchWithAuth', () => {
  it('returns response directly on success', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200 });
    const { fetchWithAuth } = await import('../client/refresh');
    const res = await fetchWithAuth('/api/data');
    expect(res.status).toBe(200);
  });

  it('retries with refresh on 401', async () => {
    mockFetch
      .mockResolvedValueOnce({ ok: false, status: 401 })                     // first call → 401
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'tok' }) }) // refresh
      .mockResolvedValueOnce({ ok: true, status: 200 });                     // retry
    const { fetchWithAuth } = await import('../client/refresh');
    const res = await fetchWithAuth('/api/data');
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(res.status).toBe(200);
  });

  it('returns 401 response when refresh fails', async () => {
    mockFetch
      .mockResolvedValueOnce({ ok: false, status: 401 })
      .mockResolvedValueOnce({ ok: false, json: async () => ({}) });
    const { fetchWithAuth } = await import('../client/refresh');
    const res = await fetchWithAuth('/api/data');
    expect(res.status).toBe(401);
  });
});

describe('logout', () => {
  it('calls logout endpoint', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true });
    const { logout } = await import('../client/refresh');
    await logout();
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/auth/logout',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('handles logout network error gracefully', async () => {
    mockFetch.mockRejectedValueOnce(new Error('Network'));
    const { logout } = await import('../client/refresh');
    await expect(logout()).resolves.toBeUndefined();
  });
});

describe('refreshAccessToken — concurrent calls', () => {
  it('queues concurrent refresh calls and resolves them together', async () => {
    vi.resetModules();

    let resolveFirst!: () => void;
    const firstStarted = new Promise<void>(res => { resolveFirst = res; });

    mockFetch
      .mockImplementationOnce(() => {
        resolveFirst();
        return new Promise(res =>
          setTimeout(() => res({ ok: true, json: async () => ({ token: 'shared-token' }) }), 10)
        );
      });

    const { refreshAccessToken } = await import('../client/refresh');

    const [first, second] = await Promise.all([
      refreshAccessToken(),
      firstStarted.then(() => refreshAccessToken()),
    ]);

    expect(first).toBe('shared-token');
    expect(second).toBe('shared-token');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe('fetchWithAuth — logoutFn on 401 refresh failure', () => {
  it('calls logoutFn when refresh fails on 401', async () => {
    vi.resetModules();
    const logoutFn = vi.fn().mockResolvedValue(undefined);
    mockFetch
      .mockResolvedValueOnce({ ok: false, status: 401 })
      .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) });   // refresh refused
    const { fetchWithAuth } = await import('../client/refresh');
    const res = await fetchWithAuth('/api/data', {}, logoutFn);
    expect(res.status).toBe(401);
    expect(logoutFn).toHaveBeenCalledTimes(1);
  });
});
