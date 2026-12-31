import { notifyError } from '../../core/notifications';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type {
  HotelProviderCityOption,
  HotelProviderName,
  HotelProviderSettings,
} from '@sanpay/models';
import { HlmAlertImports } from '@sanpay/ui/alert';
import { HlmBadgeImports } from '@sanpay/ui/badge';
import { HlmButtonImports } from '@sanpay/ui/button';
import { HlmCardImports } from '@sanpay/ui/card';
import { HlmCheckboxImports } from '@sanpay/ui/checkbox';
import { HlmFieldImports } from '@sanpay/ui/field';
import { HlmInputImports } from '@sanpay/ui/input';
import { HlmSelectImports } from '@sanpay/ui/select';
import { HlmSwitchImports } from '@sanpay/ui/switch';
import {
  AdminApiService,
  AdminTestSmsResult,
  apiError,
} from '../../core/admin-api.service';
import { AdminAuthService } from '../../core/admin-auth.service';
import {
  ADMIN_ROLE_LABELS,
  HOTEL_PROVIDER_LABELS,
  jalaliTime,
} from '../../core/format';

/** تبدیل ارقام فارسی و عربی به انگلیسی و حذف فاصله‌ها */
function normalizeMobile(raw: string): string {
  return raw
    .trim()
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/\s+/g, '');
}

/** نرمال‌سازی نام شهر برای تطبیق و dedup — ی/ک عربی، نیم‌فاصله و فاصلهٔ اضافه */
function normalizeFa(raw: string): string {
  return (raw ?? '')
    .replace(/[\u064a\u0649]/g, 'ی') // arabic yeh / alef maksura
    .replace(/\u0643/g, 'ک') // arabic kaf
    .replace(/\u200c/g, ' ') // zwnj
    .replace(/\s+/g, ' ')
    .trim();
}

type CityChoice = 'default' | HotelProviderName;

interface CityRow {
  key: string;
  name: string;
  provider: HotelProviderName;
}

/** حساب کاربری مدیر: مشخصات، تغییر رمز و تست ارسال پیامک */
@Component({
  selector: 'app-settings',
  imports: [
    FormsModule,
    HlmAlertImports,
    HlmBadgeImports,
    HlmButtonImports,
    HlmCardImports,
    HlmCheckboxImports,
    HlmFieldImports,
    HlmInputImports,
    HlmSelectImports,
    HlmSwitchImports,
  ],
  templateUrl: './settings.html',
})
export class SettingsPage {
  private readonly auth = inject(AdminAuthService);
  private readonly api = inject(AdminApiService);

  protected readonly profile = this.auth.profile;
  protected readonly roleLabels = ADMIN_ROLE_LABELS;
  protected readonly jalaliTime = jalaliTime;

  protected readonly canTestSms = computed(() => {
    const role = this.profile()?.role;
    return role === 'SUPER_ADMIN' || role === 'ADMIN';
  });

  // ─── تأمین‌کنندگان هتل ────────────────────────────────────────────────
  protected readonly providerLabels = HOTEL_PROVIDER_LABELS;
  protected readonly canManageProviders = this.canTestSms;
  protected readonly providersLoading = signal(false);
  protected readonly providersSaving = signal(false);
  protected readonly providersNotice = signal<string | null>(null);

  protected readonly hotelyarOn = signal(false);
  protected readonly eghamat24On = signal(true);
  protected readonly defaultProvider = signal<HotelProviderName>('EGHAMAT24');
  protected readonly savedCityProviders = signal<
    Record<string, HotelProviderName>
  >({});
  protected readonly allCityRows = signal<CityRow[]>([]);
  protected readonly cityChoice = signal<Record<string, CityChoice>>({});
  protected readonly citySearch = signal('');
  protected readonly onlyCustom = signal(false);

  protected readonly cityRows = computed(() => {
    const q = normalizeFa(this.citySearch());
    const onlyCustom = this.onlyCustom();
    const custom = this.savedCityProviders();
    return this.allCityRows()
      .filter((row) => {
        if (q && !normalizeFa(row.name).includes(q)) return false;
        if (onlyCustom) {
          const k = normalizeFa(row.name);
          const has = Object.keys(custom).some(
            (key) => k.includes(normalizeFa(key)) || normalizeFa(key).includes(k),
          );
          if (!has) return false;
        }
        return true;
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'fa'));
  });

  constructor() {
    void this.loadProviders();
  }

  protected async loadProviders(): Promise<void> {
    this.providersLoading.set(true);
    try {
      const res = await this.api.hotelProviders();
      this.applyProviders(res.settings, res.cities);
    } catch {
      /* absence of the section must not break the rest of the page */
    } finally {
      this.providersLoading.set(false);
    }
  }

  private applyProviders(
    settings: HotelProviderSettings,
    cities: HotelProviderCityOption[],
  ): void {
    this.hotelyarOn.set(settings.hotelyarEnabled);
    this.eghamat24On.set(settings.eghamat24Enabled);
    this.defaultProvider.set(settings.defaultProvider);
    this.savedCityProviders.set(settings.cityProviders ?? {});

    const seen = new Map<string, CityRow>();
    for (const city of cities) {
      const key = normalizeFa(city.name);
      if (!key || seen.has(key)) continue;
      seen.set(key, { key, name: city.name, provider: city.provider });
    }
    const rows = [...seen.values()];
    this.allCityRows.set(rows);

    const choice: Record<string, CityChoice> = {};
    for (const row of rows) {
      const k = normalizeFa(row.name);
      const hit = Object.entries(this.savedCityProviders()).find(
        ([ov]) => k.includes(normalizeFa(ov)) || normalizeFa(ov).includes(k),
      );
      choice[row.key] = hit ? hit[1] : 'default';
    }
    this.cityChoice.set(choice);
  }

  protected toggleProvider(which: 'hotelyar' | 'eghamat24', on: boolean): void {
    if (which === 'hotelyar') this.hotelyarOn.set(on);
    else this.eghamat24On.set(on);
    if (!this.hotelyarOn() && !this.eghamat24On()) {
      // never allow both off — revert the change
      if (which === 'hotelyar') this.hotelyarOn.set(true);
      else this.eghamat24On.set(true);
      notifyError('حداقل یکی از تأمین‌کنندگان باید فعال بماند');
      return;
    }
    if (!this.hotelyarOn()) this.defaultProvider.set('EGHAMAT24');
    else if (!this.eghamat24On()) this.defaultProvider.set('HOTELYAR');
  }

  protected setCityChoice(
    key: string,
    value: CityChoice | null | undefined,
  ): void {
    if (value === 'default' || value === 'HOTELYAR' || value === 'EGHAMAT24') {
      this.cityChoice.update((all) => ({ ...all, [key]: value }));
    }
  }

  protected onDefaultProviderChange(
    value: HotelProviderName | null | undefined,
  ): void {
    if (value === 'HOTELYAR' || value === 'EGHAMAT24') {
      this.defaultProvider.set(value);
    }
  }

  protected async saveProviders(): Promise<void> {
    if (this.providersSaving()) return;
    if (!this.hotelyarOn() && !this.eghamat24On()) {
      notifyError('حداقل یکی از تأمین‌کنندگان باید فعال بماند');
      return;
    }
    const cityProviders: Record<string, HotelProviderName> = {};
    for (const row of this.allCityRows()) {
      const choice = this.cityChoice()[row.key];
      if (choice && choice !== 'default') cityProviders[row.name] = choice;
    }

    this.providersSaving.set(true);
    this.providersNotice.set(null);
    try {
      const saved = await this.api.updateHotelProviders({
        hotelyarEnabled: this.hotelyarOn(),
        eghamat24Enabled: this.eghamat24On(),
        defaultProvider: this.defaultProvider(),
        cityProviders,
      });
      this.applyProviders(saved, this.allCityRows().map((r) => ({
        id: r.key,
        name: r.name,
        provider: this.savedCityProviders()[r.name] ?? this.defaultProvider(),
      })));
      this.providersNotice.set('تنظیمات ذخیره شد و بلافاصله اعمال می‌شود.');
      // reload city list from the server so assignments match the new routing
      await this.loadProviders();
    } catch (caught) {
      notifyError(apiError(caught, 'ذخیرهٔ تنظیمات تأمین‌کنندگان ممکن نشد'));
    } finally {
      this.providersSaving.set(false);
    }
  }

  protected readonly current = signal('');
  protected readonly next = signal('');
  protected readonly repeat = signal('');
  protected readonly saving = signal(false);
  protected readonly notice = signal<string | null>(null);

  protected readonly testPhone = signal('');
  protected readonly sendingSms = signal(false);
  protected readonly smsResult = signal<AdminTestSmsResult | null>(null);
  protected readonly smsError = signal<string | null>(null);

  protected async submit(): Promise<void> {
    if (this.saving()) return;
    this.notice.set(null);

    if (this.next().length < 8) {
      notifyError('رمز جدید باید حداقل ۸ نویسه باشد');
      return;
    }
    if (this.next() !== this.repeat()) {
      notifyError('تکرار رمز جدید یکی نیست');
      return;
    }

    this.saving.set(true);
    try {
      await this.auth.changePassword(this.current(), this.next());
      this.current.set('');
      this.next.set('');
      this.repeat.set('');
      this.notice.set('رمز عبور تغییر کرد.');
    } catch (caught) {
      notifyError(apiError(caught, 'تغییر رمز ممکن نشد'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async sendTestSms(): Promise<void> {
    if (this.sendingSms()) return;
    this.smsResult.set(null);
    this.smsError.set(null);

    const phone = normalizeMobile(this.testPhone());
    if (!/^09\d{9}$/.test(phone)) {
      const msg = 'شماره موبایل باید ۱۱ رقم و با 09 شروع شود';
      this.smsError.set(msg);
      notifyError(msg);
      return;
    }

    this.sendingSms.set(true);
    try {
      const result = await this.api.sendTestSms(phone);
      this.smsResult.set(result);
    } catch (caught) {
      const msg = apiError(caught, 'ارسال پیامک تستی ممکن نشد');
      this.smsError.set(msg);
      notifyError(msg);
    } finally {
      this.sendingSms.set(false);
    }
  }
}
