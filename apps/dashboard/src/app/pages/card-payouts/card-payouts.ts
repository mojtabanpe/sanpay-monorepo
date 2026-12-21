import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterModule } from '@angular/router';
import {
  AdminCardPayout,
  AdminPersonalTransaction,
  CARD_PAYOUT_STATE_LABELS,
  CardPayoutState,
} from '@sanpay/models';
import { HlmBadgeImports } from '@sanpay/ui/badge';
import { HlmButtonImports } from '@sanpay/ui/button';
import { HlmCardImports } from '@sanpay/ui/card';
import { HlmFieldImports } from '@sanpay/ui/field';
import { HlmInputImports } from '@sanpay/ui/input';
import { HlmTableImports } from '@sanpay/ui/table';
import { HlmToggleGroupImports } from '@sanpay/ui/toggle-group';
import { AdminApiService, apiError } from '../../core/admin-api.service';
import { fa, gatewayStatusVariant, jalaliTime, toman } from '../../core/format';
import { notifyError } from '../../core/notifications';

type View = 'payouts' | 'personal';

/**
 * «واریز به کارت بانکی» — فقط خواندن. واریزها خودکار اجرا می‌شوند؛ اینجا
 * فقط فهرست واریزها و تراکنش‌های کیف پول شخصی دیده و پیگیری می‌شود.
 */
@Component({
  selector: 'app-card-payouts',
  imports: [
    RouterModule,
    HlmBadgeImports,
    HlmButtonImports,
    HlmCardImports,
    HlmFieldImports,
    HlmInputImports,
    HlmTableImports,
    HlmToggleGroupImports,
  ],
  templateUrl: './card-payouts.html',
})
export class CardPayoutsPage {
  private readonly api = inject(AdminApiService);
  private readonly route = inject(ActivatedRoute);

  protected readonly toman = toman;
  protected readonly fa = fa;
  protected readonly jalaliTime = jalaliTime;
  protected readonly variant = gatewayStatusVariant;
  protected readonly stateLabels = CARD_PAYOUT_STATE_LABELS;
  protected readonly states: (CardPayoutState | '')[] = [
    '',
    ...(Object.keys(CARD_PAYOUT_STATE_LABELS) as CardPayoutState[]),
  ];

  protected readonly view = signal<View>(
    this.route.snapshot.queryParamMap.get('view') === 'personal'
      ? 'personal'
      : 'payouts',
  );
  protected readonly payouts = signal<AdminCardPayout[]>([]);
  protected readonly personal = signal<AdminPersonalTransaction[]>([]);
  protected readonly total = signal(0);
  protected readonly sumBankFee = signal(0);
  protected readonly sumAmount = signal(0);
  protected readonly page = signal(1);
  protected readonly pageSize = 30;
  protected readonly pageCount = computed(() =>
    Math.max(1, Math.ceil(this.total() / this.pageSize)),
  );
  protected readonly loading = signal(false);

  protected readonly query = signal('');
  protected readonly state = signal<CardPayoutState | ''>('');
  /** فیلتر کارمند از پروندهٔ کارمند (`?employeeId=`) — فقط برای تراکنش‌ها */
  protected readonly employeeId = signal(
    this.route.snapshot.queryParamMap.get('employeeId') ?? '',
  );

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    const q = this.query().trim() || undefined;
    try {
      if (this.view() === 'payouts') {
        const result = await this.api.cardPayouts({
          q,
          state: this.state() || undefined,
          page: this.page(),
          pageSize: this.pageSize,
        });
        this.payouts.set(result.items);
        this.total.set(result.total);
        this.sumAmount.set(result.sumAmount);
        this.sumBankFee.set(result.sumBankFee);
      } else {
        const result = await this.api.personalTransactions({
          q,
          employeeId: this.employeeId() || undefined,
          page: this.page(),
          pageSize: this.pageSize,
        });
        this.personal.set(result.items);
        this.total.set(result.total);
      }
    } catch (caught) {
      notifyError(apiError(caught, 'خواندن اطلاعات واریز به کارت ممکن نشد'));
    } finally {
      this.loading.set(false);
    }
  }

  protected setView(value: View | null): void {
    if (!value || value === this.view()) return;
    this.view.set(value);
    this.total.set(0);
    this.search();
  }

  protected setState(value: CardPayoutState | '' | null): void {
    this.state.set(value ?? '');
    this.search();
  }

  protected search(): void {
    this.page.set(1);
    void this.load();
  }

  protected changePage(delta: number): void {
    const next = this.page() + delta;
    if (next < 1 || (next - 1) * this.pageSize >= this.total()) return;
    this.page.set(next);
    void this.load();
  }

  protected clearFilters(): void {
    this.query.set('');
    this.state.set('');
    this.employeeId.set('');
    this.search();
  }
}
