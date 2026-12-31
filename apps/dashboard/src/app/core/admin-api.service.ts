import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  AdminHotelCancelApprove,
  AdminHotelCancelRequest,
  HotelCancelRequestStatus,
  AdminBookingRow,
  HotelRefundPreview,
  HotelRefundResult,
  AdminCardPayoutPage,
  AdminPersonalTransactionPage,
  AdminFlightBookingRow,
  AdminTourismSplitReport,
  AdminPaymentPage,
  AdminCompanyRow,
  AdminGatewayPaymentDetail,
  AdminGatewayPaymentRow,
  AdminRefundWallet,
  AdminUpgInquiry,
  AdminUpgReviewCount,
  AdminUpgReviewInput,
  AdminUpgReviewQueue,
  AdminUpgSettings,
  AdminEmployeeDetail,
  AdminEmployeeRow,
  AdminOverview,
  AdminPaymentRow,
  AdminProfile,
  AdminPermission,
  AdminStoreRow,
  AdminWalletDefinitionRow,
  WalletDeletionPreview,
  WalletDeletionResult,
  BulkAllocateInput,
  BulkAllocateResult,
  CreateSiteCostInput,
  SiteCost,
  SiteCostListResponse,
  UpdateSiteCostInput,
  ImportEmployeesInput,
  ImportEmployeesResult,
  CreateEmployeeInput,
  CreateCompanyInput,
  CreateStoreInput,
  CreateWalletDefinitionInput,
  Paginated,
  UpdateEmployeeInput,
  UpdateCompanyInput,
  UpdateStoreInput,
  UpdateWalletDefinitionInput,
  HotelProvidersResponse,
  UpdateHotelProvidersInput,
} from '@sanpay/models';
import { firstValueFrom } from 'rxjs';

export interface AdminTestSmsResult {
  ok: boolean;
  mode: 'console' | 'smsir';
  lineNumber: number;
  message: string;
  providerStatus?: number | null;
  providerMessage?: string | null;
  httpStatus?: number | null;
}

/** پارامترهای فهرست — کلیدهای خالی حذف می‌شوند */
export type Query = Record<string, string | number | undefined | null>;

export interface SettlementStoreOption {
  id: string;
  name: string;
  /** جمع خریدهای تسویه‌نشده (ریال) */
  pendingAmount: number;
  pendingCount: number;
  ibanValid: boolean;
}
export interface StoreSettlementPreviews {
  previews: StoreSettlementPreview[];
  /** فروشگاه‌هایی که پیش‌نمایش نگرفتند (بدون خرید، شبای نامعتبر…) */
  skipped: { storeId: string; storeName: string; error: string }[];
}
export interface StoreSettlementPreview {
  storeId: string;
  storeName: string;
  beneficiaryName: string;
  destinationIban: string;
  paymentCount: number;
  totalAmount: number;
  previewToken: string;
  expiresAt: string;
  mode: 'mock' | 'live';
  apiUrl: string;
}

export interface SettlementItemView {
  id: string;
  beneficiaryName: string;
  beneficiaryType: 'STORE' | 'HOTELYAR' | 'EGHAMAT24';
  amount: number;
  status: string;
  followUpCode: string | null;
  error: string | null;
  settledAt: string | null;
  retryOfId: string | null;
}

/** یک سطر جدول تسویه‌ها — یک انتقال تومان */
export interface SettlementItemRow {
  id: string;
  beneficiaryName: string;
  beneficiaryType: 'STORE' | 'HOTELYAR' | 'EGHAMAT24';
  amount: number;
  status: string;
  followUpCode: string | null;
  error: string | null;
  createdAt: string;
  settledAt: string | null;
  retryOfId: string | null;
  trackerId?: string;
  /** برای این انتقال ناموفق قبلاً تلاش مجدد ساخته شده */
  retried: boolean;
  batch: {
    id: string;
    runKey: string;
    status: string;
    error: string | null;
    canResume?: boolean;
    canInquire?: boolean;
    tomanStatus?: number | null;
    tomanBatchUuid?: string | null;
  };
}

export interface SettlementItemPage {
  items: SettlementItemRow[];
  total: number;
  /** جمع مبلغ همهٔ صفحه‌های فیلترشده */
  sumAmount: number;
}

export interface SettlementBatchView {
  tomanStatus?: number | null;
  id: string;
  runKey: string;
  status: string;
  totalAmount: number;
  itemCount: number;
  createdAt: string;
  items: SettlementItemView[];
  error: string | null;
}

@Injectable({ providedIn: 'root' })
export class AdminApiService {
  private readonly http = inject(HttpClient);

  // ─── نمای کلی ─────────────────────────────────────────────────────────
  overview() {
    return this.get<AdminOverview>('/api/admin/overview');
  }

  // ─── شرکت‌ها ──────────────────────────────────────────────────────────────
  companies(query: Query = {}) {
    return this.get<Paginated<AdminCompanyRow>>('/api/admin/companies', query);
  }

  createCompany(input: CreateCompanyInput) {
    return this.post<AdminCompanyRow>('/api/admin/companies', input);
  }

  updateCompany(id: string, input: UpdateCompanyInput) {
    return this.patch<AdminCompanyRow>(`/api/admin/companies/${id}`, input);
  }

  // ─── کارمندان ─────────────────────────────────────────────────────────
  employees(query: Query = {}) {
    return this.get<Paginated<AdminEmployeeRow>>('/api/admin/employees', query);
  }

  downloadEmployeesExcel(query: Query) {
    return this.downloadExcel(
      '/api/admin/employees/export.xlsx',
      'employees',
      query,
    );
  }

  employee(id: string) {
    return this.get<AdminEmployeeDetail>(`/api/admin/employees/${id}`);
  }

  createEmployee(input: CreateEmployeeInput) {
    return this.post<AdminEmployeeRow>('/api/admin/employees', input);
  }

  importEmployees(input: ImportEmployeesInput) {
    return this.post<ImportEmployeesResult>(
      '/api/admin/employees/import',
      input,
    );
  }

  updateEmployee(id: string, input: UpdateEmployeeInput) {
    return this.patch<AdminEmployeeRow>(`/api/admin/employees/${id}`, input);
  }

  /** عکس پروفایل کارمند (multipart، فیلد `file`) */
  setEmployeeAvatar(id: string, file: File) {
    const body = new FormData();
    body.append('file', file);
    return this.post<{ avatarUrl: string | null }>(
      `/api/admin/employees/${id}/avatar`,
      body,
    );
  }

  removeEmployeeAvatar(id: string) {
    return firstValueFrom(
      this.http.delete<{ avatarUrl: null }>(
        `/api/admin/employees/${id}/avatar`,
      ),
    );
  }

  deleteEmployee(id: string) {
    return firstValueFrom(
      this.http.delete<{ ok: boolean }>(`/api/admin/employees/${id}`),
    );
  }

  resetEmployeePassword(id: string, password: string) {
    return this.post<{ ok: boolean }>(
      `/api/admin/employees/${id}/reset-password`,
      { password },
    );
  }

  // ─── تخصیص کیف پول ────────────────────────────────────────────────────
  addAllocation(
    employeeId: string,
    input: { definitionId: string; cap: number; expiresAt: string },
  ) {
    return this.post(`/api/admin/employees/${employeeId}/allocations`, input);
  }

  updateAllocation(
    id: string,
    input: { cap?: number; expiresAt?: string; isActive?: boolean },
  ) {
    return this.patch(`/api/admin/allocations/${id}`, input);
  }

  topUpAllocation(id: string, amount: number) {
    return this.post(`/api/admin/allocations/${id}/top-up`, { amount });
  }

  adjustAllocation(id: string, amount: number, note: string) {
    return this.post(`/api/admin/allocations/${id}/adjust`, { amount, note });
  }

  // ─── فروشگاه‌ها ───────────────────────────────────────────────────────
  stores(query: Query = {}) {
    return this.get<Paginated<AdminStoreRow>>('/api/admin/stores', query);
  }

  createStore(input: CreateStoreInput) {
    return this.post<AdminStoreRow>('/api/admin/stores', input);
  }

  updateStore(id: string, input: UpdateStoreInput) {
    return this.patch<AdminStoreRow>(`/api/admin/stores/${id}`, input);
  }

  deleteStore(id: string) {
    return firstValueFrom(
      this.http.delete<{ ok: boolean }>(`/api/admin/stores/${id}`),
    );
  }

  resetStorePassword(id: string, password: string) {
    return this.post<{ ok: boolean }>(
      `/api/admin/stores/${id}/reset-password`,
      {
        password,
      },
    );
  }

  // ─── کیف‌پول‌ها ───────────────────────────────────────────────────────
  walletDefinitions(query: Query = {}) {
    return this.get<Paginated<AdminWalletDefinitionRow>>(
      '/api/admin/wallet-definitions',
      query,
    );
  }

  createWalletDefinition(input: CreateWalletDefinitionInput) {
    return this.post<AdminWalletDefinitionRow>(
      '/api/admin/wallet-definitions',
      input,
    );
  }

  updateWalletDefinition(id: string, input: UpdateWalletDefinitionInput) {
    return this.patch<AdminWalletDefinitionRow>(
      `/api/admin/wallet-definitions/${id}`,
      input,
    );
  }

  walletDeletionPreview(id: string) {
    return this.get<WalletDeletionPreview>(
      `/api/admin/wallet-definitions/${id}/deletion-preview`,
    );
  }

  deleteWalletDefinition(id: string, note: string) {
    return firstValueFrom(
      this.http.delete<WalletDeletionResult>(
        `/api/admin/wallet-definitions/${id}`,
        { body: { note } },
      ),
    );
  }

  bulkAllocate(input: BulkAllocateInput) {
    return this.post<BulkAllocateResult>(
      '/api/admin/wallet-definitions/bulk-allocate',
      input,
    );
  }

  // ─── گزارش‌ها ─────────────────────────────────────────────────────────
  payments(query: Query = {}) {
    return this.get<AdminPaymentPage>('/api/admin/payments', query);
  }

  downloadPaymentsExcel(query: Query = {}) {
    return this.downloadExcel('/api/admin/payments.xlsx', 'payments', query);
  }

  bookings(query: Query = {}) {
    return this.get<Paginated<AdminBookingRow>>('/api/admin/bookings', query);
  }

  /** استعلام فقط‌خواندنی وضعیت هتل‌یار و پیش‌نمایش استرداد (پیگیری یا شناسهٔ هتل‌یار) */
  hotelRefundPreview(ref: string) {
    return this.get<HotelRefundPreview>(
      `/api/admin/hotel-bookings/${encodeURIComponent(ref)}/refund-preview`,
    );
  }

  /** اجرای استرداد تأییدشده؛ 409 = وضعیت عوض شده (پیش‌نمایش تازه در بدنه) */
  hotelRefund(ref: string, fingerprint: string) {
    return this.post<HotelRefundResult>(
      `/api/admin/hotel-bookings/${encodeURIComponent(ref)}/refund`,
      { fingerprint },
    );
  }

  flightBookings(query: Query = {}) {
    return this.get<Paginated<AdminFlightBookingRow>>(
      '/api/admin/flight-bookings',
      query,
    );
  }

  tourismSplit(query: Query = {}) {
    return this.get<AdminTourismSplitReport>('/api/admin/tourism-split', query);
  }

  downloadTourismSplitExcel(query: Query = {}) {
    return this.downloadExcel(
      '/api/admin/tourism-split.xlsx',
      'tourism-split',
      query,
    );
  }

  settlementItems(query: Query = {}) {
    return this.get<SettlementItemPage>('/api/admin/settlements/items', query);
  }

  settlementStores() {
    return this.get<SettlementStoreOption[]>('/api/admin/settlements/stores');
  }

  previewSettlement(storeId: string) {
    return this.post<StoreSettlementPreview>('/api/admin/settlements/preview', {
      storeId,
    });
  }

  previewSettlements(storeIds: string[]) {
    return this.post<StoreSettlementPreviews>(
      '/api/admin/settlements/preview-many',
      { storeIds },
    );
  }

  runSettlements(storeId: string, previewToken: string) {
    return this.post<SettlementBatchView>('/api/admin/settlements/run', {
      storeId,
      previewToken,
    });
  }

  reconcileSettlement(id: string) {
    return this.post<SettlementBatchView>(
      `/api/admin/settlements/${id}/reconcile`,
      {},
    );
  }

  resumeSettlement(id: string) {
    return this.post<SettlementBatchView>(
      `/api/admin/settlements/${id}/resume`,
      {},
    );
  }

  retrySettlementItem(id: string) {
    return this.post<SettlementBatchView>(
      `/api/admin/settlements/items/${id}/retry`,
      {},
    );
  }

  // ─── UPG: پرداخت‌های درگاه ──────────────────────────────────────────────
  gatewayPayments(query: Query = {}) {
    return this.get<Paginated<AdminGatewayPaymentRow>>(
      '/api/admin/upg/payments',
      query,
    );
  }

  gatewayPayment(id: string) {
    return this.get<AdminGatewayPaymentDetail>(`/api/admin/upg/payments/${id}`);
  }

  inquireGatewayPayment(id: string) {
    return this.post<AdminUpgInquiry>(
      `/api/admin/upg/payments/${id}/inquire`,
      {},
    );
  }

  reviewGatewayPayment(id: string, input: AdminUpgReviewInput) {
    return this.post<AdminGatewayPaymentDetail>(
      `/api/admin/upg/payments/${id}/review`,
      input,
    );
  }

  inquireGatewayRefund(id: string) {
    return this.post<AdminUpgInquiry>(
      `/api/admin/upg/refunds/${id}/inquire`,
      {},
    );
  }

  reviewGatewayRefund(id: string, input: AdminUpgReviewInput) {
    return this.post<AdminGatewayPaymentDetail>(
      `/api/admin/upg/refunds/${id}/review`,
      input,
    );
  }

  hotelCancelRequests(status?: HotelCancelRequestStatus) {
    return this.get<AdminHotelCancelRequest[]>(
      '/api/admin/hotel-cancel-requests',
      { status },
    );
  }

  approveHotelCancel(id: string, body: AdminHotelCancelApprove) {
    return this.post<{ id: string; status: 'APPROVED'; refunded: number }>(
      `/api/admin/hotel-cancel-requests/${id}/approve`,
      body,
    );
  }

  rejectHotelCancel(id: string, note: string) {
    return this.post<{ id: string; status: 'REJECTED' }>(
      `/api/admin/hotel-cancel-requests/${id}/reject`,
      { note },
    );
  }

  upgReviewQueue() {
    return this.get<AdminUpgReviewQueue>('/api/admin/upg/review-queue');
  }

  /** «واریز به کارت بانکی» — فقط خواندن */
  cardPayouts(query: Query = {}) {
    return this.get<AdminCardPayoutPage>('/api/admin/card-payouts', query);
  }

  personalTransactions(query: Query = {}) {
    return this.get<AdminPersonalTransactionPage>(
      '/api/admin/card-payouts/personal-transactions',
      query,
    );
  }

  upgReviewCount() {
    return this.get<AdminUpgReviewCount>('/api/admin/upg/review-queue/count');
  }

  refundWallets() {
    return this.get<AdminRefundWallet[]>('/api/admin/upg/refund-wallets');
  }

  upgSettings() {
    return this.get<AdminUpgSettings>('/api/admin/upg/settings');
  }

  // ─── کاربران داشبورد ──────────────────────────────────────────────────
  admins() {
    return this.get<AdminProfile[]>('/api/admin/admins');
  }

  createAdmin(input: {
    username: string;
    name: string;
    password: string;
    role?: string;
    permissions?: AdminPermission[];
  }) {
    return this.post<AdminProfile>('/api/admin/admins', input);
  }

  updateAdmin(
    id: string,
    input: {
      name?: string;
      role?: string;
      isActive?: boolean;
      permissions?: AdminPermission[];
    },
  ) {
    return this.patch<AdminProfile>(`/api/admin/admins/${id}`, input);
  }

  resetAdminPassword(id: string, password: string) {
    return this.post<{ ok: boolean }>(
      `/api/admin/admins/${id}/reset-password`,
      {
        password,
      },
    );
  }

  /** ارسال پیامک آزمایشی بدون پترن از روی سرور برای بررسی خط و اتصال sms.ir */
  sendTestSms(phone: string) {
    return this.post<AdminTestSmsResult>('/api/admin/settings/test-sms', {
      phone,
    });
  }

  // ─── پایه ─────────────────────────────────────────────────────────────
  private async downloadExcel(
    path: string,
    report: string,
    query: Query,
  ): Promise<void> {
    const blob = await firstValueFrom(
      this.http.get(path, {
        params: this.params(query),
        responseType: 'blob',
      }),
    );
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `sanpay-${report}-${new Date().toISOString().slice(0, 10)}.xlsx`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  // ─── هزینه‌های سایت (فقط SUPER_ADMIN) ──────────────────────────────────
  siteCosts(query: Query = {}) {
    return this.get<SiteCostListResponse>('/api/admin/site-costs', query);
  }

  createSiteCost(input: CreateSiteCostInput) {
    return this.post<SiteCost>('/api/admin/site-costs', input);
  }

  updateSiteCost(id: string, input: UpdateSiteCostInput) {
    return this.patch<SiteCost>(`/api/admin/site-costs/${id}`, input);
  }

  deleteSiteCost(id: string) {
    return firstValueFrom(
      this.http.delete<{ ok: boolean }>(`/api/admin/site-costs/${id}`),
    );
  }

  // ─── تأمین‌کنندگان هتل (تنظیمات مسیریابی در پنل ادمین) ─────────────
  hotelProviders() {
    return this.get<HotelProvidersResponse>('/api/admin/tourism/hotel-providers');
  }

  updateHotelProviders(input: UpdateHotelProvidersInput) {
    return this.put<HotelProvidersResponse['settings']>(
      '/api/admin/tourism/hotel-providers',
      input,
    );
  }

  private get<T>(url: string, query: Query = {}) {
    return firstValueFrom(
      this.http.get<T>(url, { params: this.params(query) }),
    );
  }

  private params(query: Query): HttpParams {
    let params = new HttpParams();
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue;
      params = params.set(key, String(value));
    }
    return params;
  }

  private post<T>(url: string, body: unknown) {
    return firstValueFrom(this.http.post<T>(url, body));
  }

  private patch<T>(url: string, body: unknown) {
    return firstValueFrom(this.http.patch<T>(url, body));
  }

  private put<T>(url: string, body: unknown) {
    return firstValueFrom(this.http.put<T>(url, body));
  }
}

/** پیام خطای قابل‌نمایش از پاسخ خطای Nest */
export function apiError(caught: unknown, fallback: string): string {
  if (caught instanceof Error && !(caught as { error?: unknown }).error)
    return caught.message;
  const message = (caught as { error?: { message?: unknown } })?.error?.message;
  if (typeof message === 'string') return message;
  if (Array.isArray(message) && typeof message[0] === 'string')
    return message[0];
  return fallback;
}
