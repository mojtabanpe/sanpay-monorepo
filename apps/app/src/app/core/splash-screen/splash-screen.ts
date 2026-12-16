import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  InjectionToken,
  OnDestroy,
  ViewChild,
  inject,
  signal,
} from '@angular/core';

export const SPLASH_SEEN_KEY = 'sanpay:splash:seen';
export const SPLASH_SAFETY_TIMEOUT_MS = 6500;
export const SPLASH_FADE_MS = 320;

const PAYMENT_RETURN_PARAMS = new Set([
  'authority',
  'status',
  'trackid',
  'refid',
  'rescode',
  'token',
  'state',
  'refnum',
  'traceno',
  'rrn',
  'payment',
  'paymentid',
  'intentid',
  'gateway',
  'callback',
]);

export interface SplashEnvironment {
  getPathname(): string;
  getSearch(): string;
  prefersReducedMotion(): boolean;
  readSeen(): boolean;
  markSeen(): void;
}

export function isPaymentReturnLocation(
  pathname: string,
  search: string,
): boolean {
  const path = (pathname || '').toLowerCase();
  if (
    /^\/upg(\/|$)/.test(path) ||
    /(^|\/)(callback|payment-result|gateway)(\/|$)/.test(path)
  ) {
    return true;
  }
  if (search) {
    const params = new URLSearchParams(search);
    for (const key of params.keys()) {
      if (PAYMENT_RETURN_PARAMS.has(key.toLowerCase())) {
        return true;
      }
    }
  }
  return false;
}

function defaultSplashEnvironment(): SplashEnvironment {
  return {
    getPathname: () =>
      typeof window !== 'undefined' ? window.location.pathname : '',
    getSearch: () =>
      typeof window !== 'undefined' ? window.location.search : '',
    prefersReducedMotion: () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    readSeen: () => {
      try {
        return (
          typeof sessionStorage !== 'undefined' &&
          sessionStorage.getItem(SPLASH_SEEN_KEY) === '1'
        );
      } catch {
        return false;
      }
    },
    markSeen: () => {
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem(SPLASH_SEEN_KEY, '1');
        }
      } catch {
        // Ignore storage errors in restricted browsing modes.
      }
    },
  };
}

export const SPLASH_ENVIRONMENT = new InjectionToken<SplashEnvironment>(
  'SPLASH_ENVIRONMENT',
  {
    providedIn: 'root',
    factory: defaultSplashEnvironment,
  },
);

@Component({
  selector: 'app-splash-screen',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (visible()) {
      <div
        class="fixed inset-0 z-[9999] flex items-center justify-center bg-black transition-opacity duration-300 ease-out"
        [class.opacity-0]="closing()"
        [class.pointer-events-none]="closing()"
        role="dialog"
        aria-modal="true"
        aria-label="صفحهٔ خوش‌آمدگویی صنعت‌پی"
        data-testid="splash-overlay"
      >
        <video
          #videoEl
          class="block h-full w-full select-none border-0 bg-black object-contain outline-none"
          src="splash.mp4"
          autoplay
          muted
          playsinline
          preload="auto"
          tabindex="-1"
          (ended)="dismiss()"
          (error)="dismissImmediately()"
        ></video>
        <button
          type="button"
          class="fixed z-10 rounded-full border border-white/25 bg-black/55 px-3.5 py-1.5 text-xs font-medium text-white/95 backdrop-blur-sm transition hover:bg-black/75 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          style="top: max(16px, env(safe-area-inset-top)); inset-inline-end: 16px;"
          data-testid="splash-skip"
          (click)="dismiss()"
        >
          رد کردن
        </button>
      </div>
    }
  `,
})
export class SplashScreenComponent implements AfterViewInit, OnDestroy {
  private readonly env = inject(SPLASH_ENVIRONMENT);

  @ViewChild('videoEl')
  private videoEl?: ElementRef<HTMLVideoElement>;

  readonly visible = signal(false);
  readonly closing = signal(false);

  private safetyTimer: ReturnType<typeof setTimeout> | null = null;
  private fadeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    if (this.shouldShow()) {
      this.env.markSeen();
      this.visible.set(true);
    }
  }

  private shouldShow(): boolean {
    if (this.env.readSeen()) return false;
    if (this.env.prefersReducedMotion()) {
      this.env.markSeen();
      return false;
    }
    if (isPaymentReturnLocation(this.env.getPathname(), this.env.getSearch())) {
      return false;
    }
    return true;
  }

  ngAfterViewInit(): void {
    if (!this.visible()) return;

    this.safetyTimer = setTimeout(() => {
      this.dismiss();
    }, SPLASH_SAFETY_TIMEOUT_MS);

    const video = this.videoEl?.nativeElement;
    if (!video) return;

    video.muted = true;
    const playResult = video.play?.();
    if (playResult && typeof playResult.catch === 'function') {
      playResult.catch(() => {
        this.dismissImmediately();
      });
    }
  }

  dismiss(): void {
    if (!this.visible() || this.closing()) return;
    this.clearSafetyTimer();
    this.closing.set(true);
    this.fadeTimer = setTimeout(() => {
      this.fadeTimer = null;
      this.visible.set(false);
    }, SPLASH_FADE_MS);
  }

  dismissImmediately(): void {
    this.clearTimers();
    this.closing.set(false);
    this.visible.set(false);
  }

  ngOnDestroy(): void {
    this.clearTimers();
  }

  private clearSafetyTimer(): void {
    if (this.safetyTimer !== null) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearSafetyTimer();
    if (this.fadeTimer !== null) {
      clearTimeout(this.fadeTimer);
      this.fadeTimer = null;
    }
  }
}
