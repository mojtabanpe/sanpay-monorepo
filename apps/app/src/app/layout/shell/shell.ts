import {
  Component,
  HostListener,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import {
  NavigationEnd,
  Router,
  RouterLink,
  RouterLinkActive,
  RouterOutlet,
} from '@angular/router';
import { HlmButtonImports } from '@sanpay/ui/button';
import { AuthService } from '@sanpay/applets/auth';
import { filter, map } from 'rxjs';

@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, HlmButtonImports],
  templateUrl: './shell.html',
})
export class ShellComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  protected readonly company = computed(() => this.auth.profile()?.company);

  /** مسیر فعلی بعد از هر ناوبری؛ مبنای نشانگر تب و دکمهٔ بازگشت است. */
  private readonly currentUrl = toSignal(
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );

  /**
   * جای تبِ فعال در نوار پایین (۰ تا ۴، هم‌ترتیب با آیتم‌های نوار). دکمهٔ
   * مرکزی QR تب نیست؛ در /qr و /upg مقدار ‎-1 است و نشانگر پنهان می‌شود.
   */
  protected readonly activeTabIndex = computed(() => {
    const path = this.currentUrl().split(/[?#]/)[0];
    if (path === '/' || path === '/home') return 0;
    if (path.startsWith('/stores')) return 1;
    if (path.startsWith('/tourism')) return 3;
    if (path.startsWith('/profile')) return 4;
    return -1;
  });

  protected readonly isHome = computed(() => this.activeTabIndex() === 0);

  /** نوار بالا بعد از کمی اسکرول برجسته می‌شود تا از محتوای زیرش جدا شود. */
  protected readonly scrolled = signal(false);

  constructor() {
    void this.auth.refreshProfile().catch(() => undefined);
    afterNextRender(() => this.syncScrolled());
  }

  @HostListener('window:scroll')
  protected syncScrolled(): void {
    const next = window.scrollY > 8;
    if (next !== this.scrolled()) this.scrolled.set(next);
  }

  protected readonly fullName = computed(() => {
    const profile = this.auth.profile();
    return profile ? `${profile.firstName} ${profile.lastName}` : '';
  });

  protected readonly logoutBusy = signal(false);
  protected readonly logoutError = signal(false);

  protected async logout(): Promise<void> {
    if (this.logoutBusy()) return;
    this.logoutBusy.set(true);
    this.logoutError.set(false);
    if (await this.auth.logout()) await this.router.navigate(['/login']);
    else this.logoutError.set(true);
    this.logoutBusy.set(false);
  }

  protected back(): void {
    if (
      ['/home', '/stores', '/qr', '/tourism', '/profile'].includes(
        this.router.url,
      )
    ) {
      void this.router.navigate(['/home']);
      return;
    }
    history.back();
  }
}
