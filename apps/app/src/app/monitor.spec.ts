import { WebMonitor } from '@sanpay/monitor';

describe('safe web diagnostics', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.removeItem('sanpay.errors.v1');
    document.getElementById('sanpay-retry')?.remove();
  });
  it('queues offline, deduplicates, retries chunks manually and never sends raw data', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const monitor = new WebMonitor('employee');
    const error = new Error(
      'ChunkLoadError https://example.invalid/PRIVATE?token=PRIVATE',
    );
    monitor.handleError(error);
    monitor.handleError(error);
    expect(document.querySelectorAll('#sanpay-retry')).toHaveLength(1);
    expect(localStorage.getItem('sanpay.errors.v1')).not.toContain('PRIVATE');
    expect(fetchMock).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/monitor/errors');
    expect(options.credentials).toBe('omit');
    expect(options.referrerPolicy).toBe('no-referrer');
    expect(options.body).not.toContain('PRIVATE');
    expect(JSON.parse(options.body)).toMatchObject({
      kind: 'web',
      code: 'CHUNK',
      online: false,
    });
    expect(localStorage.getItem('sanpay.errors.v1')).toBe('[]');
  });
});
