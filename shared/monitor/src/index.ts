import { ErrorHandler } from '@angular/core';
import { createStackParser } from '@sentry/core';
import { version } from '../../../package.json';

type Client = 'employee' | 'store' | 'admin';
const codes = ['CHUNK', 'TYPE', 'RANGE', 'RUNTIME'] as const;
type Code = (typeof codes)[number];
const paths = ['home', 'login', 'upg', 'qr', 'other'];
// Keep only bundle families and source positions. Never copy raw SDK frames.
const parseFrames = createStackParser([
  1,
  (line) => {
    const match =
      /\/(main|chunk|polyfills)(?:-[A-Za-z0-9]+)?\.js:([1-9]\d{0,5}):([1-9]\d{0,6})\)?$/.exec(
        line,
      );
    if (!match) return;
    return {
      filename: match[1] + '.js',
      lineno: Number(match[2]),
      colno: Number(match[3]),
    };
  },
]);
function safeFrames(error: unknown) {
  try {
    if (error instanceof Error && typeof error.stack === 'string')
      return parseFrames(error.stack.slice(0, 16384))
        .slice(-6)
        .map(({ filename, lineno, colno }) => ({ filename, lineno, colno }));
  } catch {
    /* Custom error accessors may throw. */
  }
  return [];
}
type Entry = {
  code: Code;
  path: string;
  online: boolean;
  frames?: ReturnType<typeof safeFrames>;
};
export class WebMonitor implements ErrorHandler {
  private readonly key = 'sanpay.errors.v1';
  private readonly seen = new Map<Code, number>();
  private readonly queue: Entry[] = [];
  private enabled?: boolean;
  private busy = false;
  private retry = false;
  constructor(private readonly app: Client) {
    if (typeof window === 'undefined') return;
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(this.key) ?? '[]');
      if (Array.isArray(saved))
        for (const item of saved.slice(-12)) {
          if (
            codes.includes(item?.code) &&
            paths.includes(item.path) &&
            typeof item.online === 'boolean'
          )
            this.queue.push({
              code: item.code,
              path: item.path,
              online: item.online,
            });
        }
    } catch {
      /* Storage is optional. */
    }
    window.addEventListener('online', () => void this.flush());
    void this.flush();
  }
  handleError(error: unknown) {
    if (typeof window === 'undefined') return;
    const value =
      error instanceof Error
        ? error.name + ' ' + error.message
        : typeof error === 'string'
          ? error
          : '';
    const code: Code =
      /ChunkLoadError|Loading chunk .*failed|dynamically imported module|Importing a module script failed|module script.*failed/i.test(
        value,
      )
        ? 'CHUNK'
        : error instanceof TypeError
          ? 'TYPE'
          : error instanceof RangeError
            ? 'RANGE'
            : 'RUNTIME';
    if (
      code === 'CHUNK' &&
      document.body &&
      !document.getElementById('sanpay-retry')
    ) {
      const button = document.createElement('button');
      button.id = 'sanpay-retry';
      button.type = 'button';
      button.dir = 'rtl';
      button.textContent = 'بخشی از برنامه بارگیری نشد. تلاش دوباره';
      button.style.cssText =
        'position:fixed;inset:auto 5% max(24px,env(safe-area-inset-bottom));z-index:2147483647;padding:16px;border:0;border-radius:12px;background:#163b49;color:white;font:inherit';
      button.onclick = () => window.location.reload();
      document.body.append(button);
    }
    const now = Date.now();
    if (now - (this.seen.get(code) ?? 0) < 30000) return;
    this.seen.set(code, now);
    if (this.enabled === false) return;
    const frames = safeFrames(error);
    const section = location.pathname.split('/')[1];
    this.queue.push({
      code,
      path: paths.includes(section) ? section : 'other',
      online: navigator.onLine,
      ...(frames.length ? { frames } : {}),
    });
    if (this.queue.length > 12) this.queue.shift();
    this.save();
    void this.flush();
  }
  private save() {
    try {
      localStorage.setItem(this.key, JSON.stringify(this.queue));
    } catch {
      /* memory only */
    }
  }
  private async flush() {
    if (this.busy || !navigator.onLine || !this.queue.length) return;
    this.busy = true;
    try {
      if (this.enabled === undefined) {
        const config = await fetch('/api/monitor/web', {
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          redirect: 'error',
          cache: 'no-store',
          signal: AbortSignal.timeout(6000),
        });
        if (!config.ok) throw new Error();
        this.enabled = (await config.json())?.[this.app] === true;
        if (!this.enabled) {
          this.queue.length = 0;
          this.save();
          return;
        }
      }
      while (this.queue.length) {
        const entry = this.queue[0];
        const res = await fetch('/api/monitor/errors', {
          method: 'POST',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...entry,
            app: this.app,
            kind: 'web',
            version,
          }),
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok && res.status !== 400) throw new Error();
        if (this.queue[0] === entry) this.queue.shift();
        this.save();
      }
    } catch {
      if (!this.retry) {
        this.retry = true;
        window.setTimeout(() => {
          this.retry = false;
          void this.flush();
        }, 60000);
      }
    } finally {
      this.busy = false;
    }
  }
}
