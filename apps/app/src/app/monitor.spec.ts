import { WebMonitor } from '@sanpay/monitor';

describe('safe web diagnostics', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.removeItem('sanpay.errors.v1');
    document.getElementById('sanpay-retry')?.remove();
  });
  it('does not post or retain errors for a disabled panel', async () => {
    const request = vi
      .fn()
      .mockResolvedValue({
        ok: true,
        json: async () => ({ store: false, employee: true }),
      });
    vi.stubGlobal('fetch', request);
    const monitor = new WebMonitor('store');
    monitor.handleError(new TypeError('PRIVATE'));
    await vi.waitFor(() =>
      expect(localStorage.getItem('sanpay.errors.v1')).toBe('[]'),
    );
    monitor.handleError(new RangeError('PRIVATE'));
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe('/api/monitor/web');
  });
  it('queues offline, deduplicates, retries chunks manually and never sends raw data', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ employee: true }),
      })
      .mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const monitor = new WebMonitor('employee');
    const error = new Error(
      'ChunkLoadError https://example.invalid/PRIVATE?token=PRIVATE',
    );
    error.stack =
      'Authorization: Bearer PRIVATE Cookie 09120000000 1234567812345678\n at PRIVATE (https://PRIVATE/main-ABCD.js:3:42)';
    monitor.handleError(error);
    monitor.handleError(error);
    expect(document.querySelectorAll('#sanpay-retry')).toHaveLength(1);
    expect(localStorage.getItem('sanpay.errors.v1')).not.toContain('PRIVATE');
    expect(fetchMock).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/monitor/web',
      expect.anything(),
    );
    const [url, options] = fetchMock.mock.calls[1];
    expect(url).toBe('/api/monitor/errors');
    expect(options.credentials).toBe('omit');
    expect(options.referrerPolicy).toBe('no-referrer');
    expect(options.body).not.toContain('PRIVATE');
    expect(JSON.parse(options.body)).toMatchObject({
      kind: 'web',
      code: 'CHUNK',
      frames: [{ filename: 'main.js', lineno: 3, colno: 42 }],
      online: false,
    });
    expect(localStorage.getItem('sanpay.errors.v1')).toBe('[]');
  });
});
