import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideMapPin, lucideSearch, lucideX } from '@ng-icons/lucide';
import { EmployeeStore } from '@sanpay/models';
import { HlmButtonImports } from '@sanpay/ui/button';
import { HlmCardImports } from '@sanpay/ui/card';
import { HlmInputGroupImports } from '@sanpay/ui/input-group';
import { HlmSkeletonImports } from '@sanpay/ui/skeleton';
import { HlmToggleGroupImports } from '@sanpay/ui/toggle-group';
import { firstValueFrom } from 'rxjs';
import { StoresService } from '../data-access/stores.service';
import { faNumber, toman } from '../format';

/** فیلتر کیف پول: '' یعنی همهٔ کیف‌پول‌ها */
type WalletFilter = string;

@Component({
  selector: 'stores-store-list',
  imports: [
    FormsModule,
    NgIcon,
    HlmButtonImports,
    HlmCardImports,
    HlmInputGroupImports,
    HlmSkeletonImports,
    HlmToggleGroupImports,
  ],
  viewProviders: [provideIcons({ lucideMapPin, lucideSearch, lucideX })],
  templateUrl: './store-list.html',
})
export class StoreListPage {
  private readonly storesService = inject(StoresService);
  private readonly router = inject(Router);

  protected readonly stores = signal<EmployeeStore[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal(false);

  protected readonly query = signal('');
  protected readonly walletFilter = signal<WalletFilter>('');
  protected readonly cityFilter = signal('');

  /** کیف‌پول‌های متمایز روی همهٔ فروشگاه‌ها — منبع دکمه‌های فیلتر */
  protected readonly walletOptions = computed(() => {
    const names = new Set<string>();
    for (const store of this.stores()) {
      for (const wallet of store.wallets) names.add(wallet.name);
    }
    return [...names];
  });

  /** شهرهای متمایز روی فروشگاه‌ها — منبع فیلتر شهر */
  protected readonly cityOptions = computed(() => {
    const cities = new Set<string>();
    for (const store of this.stores()) {
      const city = store.city?.trim();
      if (city) cities.add(city);
    }
    return [...cities].sort((a, b) => a.localeCompare(b, 'fa'));
  });

  protected readonly visibleStores = computed(() => {
    const q = this.query().trim();
    const wallet = this.walletFilter();
    const city = this.cityFilter();
    return this.stores().filter((store) => {
      if (wallet && !store.wallets.some((w) => w.name === wallet)) return false;
      if (city && (store.city?.trim() ?? '') !== city) return false;
      if (!q) return true;
      return (
        store.name.includes(q) ||
        (store.category ?? '').includes(q) ||
        (store.city ?? '').includes(q) ||
        store.code.toUpperCase().includes(q.toUpperCase())
      );
    });
  });

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(false);
    try {
      this.stores.set(await firstValueFrom(this.storesService.getStores()));
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected toggleWallet(name: string): void {
    this.walletFilter.update((current) => (current === name ? '' : name));
  }

  /** از فهرست مستقیم به پرداخت: کد فروشگاه را به تب QR می‌دهیم */
  protected pay(store: EmployeeStore): void {
    void this.router.navigate(['/qr'], {
      queryParams: { store: store.code },
    });
  }

  protected storeSubtitle(store: EmployeeStore): string {
    return [store.category, store.city, store.address]
      .map((part) => part?.trim())
      .filter((part): part is string => Boolean(part))
      .join('، ');
  }

  protected mapLink(store: EmployeeStore): string | null {
    const textDestination = [store.city, store.address]
      .map((part) => part?.trim())
      .filter((part): part is string => Boolean(part))
      .join('، ');
    const destination =
      store.latitude !== null && store.longitude !== null
        ? `${store.latitude},${store.longitude}`
        : textDestination;
    return destination
      ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}`
      : null;
  }

  protected readonly toman = toman;
  protected readonly count = faNumber;
}
