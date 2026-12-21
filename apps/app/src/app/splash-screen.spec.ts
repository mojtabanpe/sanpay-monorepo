import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import {
  SPLASH_ENVIRONMENT,
  SPLASH_FADE_MS,
  SPLASH_SAFETY_TIMEOUT_MS,
  SplashEnvironment,
  SplashScreenComponent,
  isPaymentReturnLocation,
} from './core/splash-screen/splash-screen';

function createEnv(
  overrides: Partial<SplashEnvironment & { seen: boolean }> = {},
): SplashEnvironment & { seen: boolean } {
  const env: SplashEnvironment & { seen: boolean } = {
    seen: false,
    getPathname: () => '/login',
    getSearch: () => '',
    prefersReducedMotion: () => false,
    readSeen: () => env.seen,
    markSeen: () => {
      env.seen = true;
    },
    ...overrides,
  };
  return env;
}

describe('SplashScreenComponent', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() =>
      Promise.resolve(),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  function mount(env: SplashEnvironment) {
    TestBed.configureTestingModule({
      imports: [SplashScreenComponent],
      providers: [{ provide: SPLASH_ENVIRONMENT, useValue: env }],
    });
    const fixture = TestBed.createComponent(SplashScreenComponent);
    fixture.detectChanges();
    return fixture;
  }

  it('shows once on first session entry with autoplay muted playsinline and no controls/loop', () => {
    const env = createEnv();
    const fixture = mount(env);

    expect(env.seen).toBe(true);
    const overlay = fixture.nativeElement.querySelector(
      '[data-testid="splash-overlay"]',
    );
    const video = fixture.nativeElement.querySelector(
      'video',
    ) as HTMLVideoElement;
    expect(overlay).toBeTruthy();
    expect(video).toBeTruthy();
    expect(video.getAttribute('src')).toBe('splash.mp4');
    expect(video.hasAttribute('autoplay')).toBe(true);
    expect(video.hasAttribute('muted')).toBe(true);
    expect(video.hasAttribute('playsinline')).toBe(true);
    expect(video.hasAttribute('controls')).toBe(false);
    expect(video.hasAttribute('loop')).toBe(false);
  });

  it('does not show again in the same session', () => {
    const env = createEnv({ seen: true });
    const fixture = mount(env);

    expect(
      fixture.nativeElement.querySelector('[data-testid="splash-overlay"]'),
    ).toBeNull();
  });

  it('has no skip control or dark letterbox around the video', () => {
    const fixture = mount(createEnv());
    const overlay = fixture.nativeElement.querySelector(
      '[data-testid="splash-overlay"]',
    );
    expect(overlay.querySelector('button')).toBeNull();
    expect(overlay.classList.contains('bg-white')).toBe(true);
    expect(overlay.querySelector('video').classList.contains('bg-white')).toBe(
      true,
    );
  });

  it('releases the app when autoplay is denied', async () => {
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(
      new Error('blocked'),
    );
    const fixture = mount(createEnv());
    await Promise.resolve();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('video')).toBeNull();
  });

  it('dismisses smoothly when video fires ended', () => {
    const env = createEnv();
    const fixture = mount(env);

    const video = fixture.nativeElement.querySelector(
      'video',
    ) as HTMLVideoElement;
    video.dispatchEvent(new Event('ended'));
    fixture.detectChanges();

    expect(fixture.componentInstance.closing()).toBe(true);
    vi.advanceTimersByTime(SPLASH_FADE_MS);
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('[data-testid="splash-overlay"]'),
    ).toBeNull();
  });

  it('dismisses immediately when video fires error', () => {
    const env = createEnv();
    const fixture = mount(env);

    const video = fixture.nativeElement.querySelector(
      'video',
    ) as HTMLVideoElement;
    video.dispatchEvent(new Event('error'));
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('[data-testid="splash-overlay"]'),
    ).toBeNull();
  });

  it('dismisses automatically after safety timeout if video never ends', () => {
    const env = createEnv();
    const fixture = mount(env);

    vi.advanceTimersByTime(SPLASH_SAFETY_TIMEOUT_MS);
    fixture.detectChanges();
    expect(fixture.componentInstance.closing()).toBe(true);

    vi.advanceTimersByTime(SPLASH_FADE_MS);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('[data-testid="splash-overlay"]'),
    ).toBeNull();
  });

  it('does not show on payment gateway return routes or query params', () => {
    expect(isPaymentReturnLocation('/upg/abc-123', '')).toBe(true);
    expect(isPaymentReturnLocation('/upg/abc-123/result', '')).toBe(true);
    expect(isPaymentReturnLocation('/payment/callback', '')).toBe(true);
    expect(isPaymentReturnLocation('/home', '?Authority=XYZ&Status=OK')).toBe(
      true,
    );
    expect(isPaymentReturnLocation('/home', '?trackId=999')).toBe(true);
    expect(isPaymentReturnLocation('/login', '')).toBe(false);
    expect(isPaymentReturnLocation('/home', '')).toBe(false);

    const env = createEnv({
      getPathname: () => '/upg/intent-1/result',
      getSearch: () => '?Status=OK',
    });
    const fixture = mount(env);
    expect(
      fixture.nativeElement.querySelector('[data-testid="splash-overlay"]'),
    ).toBeNull();
  });

  it('does not show when prefers-reduced-motion is enabled', () => {
    const env = createEnv({ prefersReducedMotion: () => true });
    const fixture = mount(env);
    expect(
      fixture.nativeElement.querySelector('[data-testid="splash-overlay"]'),
    ).toBeNull();
    expect(env.seen).toBe(true);
  });
});
