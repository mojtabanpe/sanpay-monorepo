import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  CardRefundItem,
  CardRefundPreview,
  CardRefundSummary,
} from '@sanpay/models';
import { HlmAlertImports } from '@sanpay/ui/alert';
import { HlmBadgeImports } from '@sanpay/ui/badge';
import { HlmButtonImports } from '@sanpay/ui/button';
import { HlmCardImports } from '@sanpay/ui/card';
import { HlmSheetImports } from '@sanpay/ui/sheet';
import { firstValueFrom } from 'rxjs';
import { ProfileService } from '../data-access/profile.service';
import { jalaliTime, toman } from '../format';

const OPEN = new Set(['SUBMITTING', 'PENDING', 'UNKNOWN']);
const RECENT = 3;

/**
 * «واریز وجه به کارت بانکی» — ماندهٔ کیف پول شخصی (پرداخت‌های کارتی قبلی، مثلاً
 * خریدی که لغو شد) با یک ضربه و به‌طور کامل به همان کارت(هایی) برمی‌گردد که با
 * آن‌ها پرداخت شده بود. پیش از تأیید، کارت مقصد و مبلغ هر کارت نشان داده می‌شود.
 * مبلغ نهایی را سرور در همان تراکنش حساب می‌کند (`{ all: true }`)، نه عددی که
 * اینجا دیده شده. فقط وقتی دیده می‌شود که مانده‌ای هست یا واریزی در جریان است.
 */
@Component({
  selector: 'profile-card-refund',
  imports: [
    HlmAlertImports,
    HlmBadgeImports,
    HlmButtonImports,
    HlmCardImports,
    HlmSheetImports,
    RouterLink,
  ],
  templateUrl: './card-refund.html',
})
export class CardRefundCard {
  private readonly profileService = inject(ProfileService);

  protected readonly summary = signal<CardRefundSummary | null>(null);
  protected readonly sheetOpen = signal(false);
  protected readonly preview = signal<CardRefundPreview | null>(null);
  protected readonly previewLoading = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly visible = computed(() => {
    const summary = this.summary();
    return (
      !!summary &&
      (summary.balance > 0 ||
        summary.refunds.some((refund) => OPEN.has(refund.status)))
    );
  });
  protected readonly recent = computed(
    () => this.summary()?.refunds.slice(0, RECENT) ?? [],
  );
  protected readonly canSubmit = computed(
    () => (this.preview()?.netAmount ?? 0) > 0 && !this.busy(),
  );

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    try {
      this.summary.set(await firstValueFrom(this.profileService.cardRefunds()));
    } catch {
      // نبودِ این کارت چیزی را خراب نمی‌کند؛ بقیهٔ پروفایل کار می‌کند
      this.summary.set(null);
    }
  }

  protected async open(): Promise<void> {
    this.preview.set(null);
    this.error.set(null);
    this.sheetOpen.set(true);
    this.previewLoading.set(true);
    try {
      this.preview.set(
        await firstValueFrom(this.profileService.cardRefundPreview()),
      );
    } catch (caught) {
      this.error.set(serverMessage(caught));
    } finally {
      this.previewLoading.set(false);
    }
  }

  protected onSheetState(state: string): void {
    if (state === 'closed' && !this.busy()) this.sheetOpen.set(false);
  }

  protected async submit(): Promise<void> {
    const plan = this.preview();
    if (!plan || !this.canSubmit()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      this.summary.set(
        await firstValueFrom(this.profileService.requestCardRefund(plan)),
      );
      this.sheetOpen.set(false);
    } catch (caught) {
      this.error.set(serverMessage(caught));
      void this.load();
    } finally {
      this.busy.set(false);
    }
  }

  protected statusLabel(refund: CardRefundItem): string {
    switch (refund.status) {
      case 'SUCCEEDED':
        return 'واریز شد';
      case 'FAILED':
      case 'DENIED':
        return 'ناموفق — به کیف شخصی برگشت';
      case 'UNKNOWN':
        return 'در حال بررسی';
      default:
        return 'در جریان';
    }
  }

  protected statusColor(refund: CardRefundItem): string {
    switch (refund.status) {
      case 'SUCCEEDED':
        return 'var(--pos-fg)';
      case 'FAILED':
      case 'DENIED':
        return 'var(--neg-fg)';
      default:
        return 'var(--warn-fg)';
    }
  }

  protected readonly toman = toman;
  protected readonly jalaliTime = jalaliTime;
}

function serverMessage(caught: unknown): string {
  const error = caught as HttpErrorResponse;
  const message = error?.error?.message;
  if (typeof message === 'string' && error.status < 500) return message;
  if (Array.isArray(message) && typeof message[0] === 'string')
    return message[0];
  return 'ثبت درخواست واریز ناموفق بود؛ کمی بعد دوباره تلاش کنید';
}
