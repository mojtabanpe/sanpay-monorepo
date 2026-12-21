import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  CardRefundInput,
  CardRefundPreview,
  CardRefundSummary,
  EmployeeProfile,
  EmployeeSessionView,
  PaymentHistoryItem,
  Receipt,
  ProfileSummary,
  PhoneChangeChallenge,
  WalletTransactionPage,
} from '@sanpay/models';
import { Observable } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class ProfileService {
  private readonly http = inject(HttpClient);

  me(): Observable<EmployeeProfile> {
    return this.http.get<EmployeeProfile>('/api/auth/me');
  }

  sessions(): Observable<EmployeeSessionView[]> {
    return this.http.get<EmployeeSessionView[]>('/api/auth/sessions');
  }

  revokeSession(id: string): Observable<{ ok: boolean }> {
    return this.http.delete<{ ok: boolean }>(
      `/api/auth/sessions/${encodeURIComponent(id)}`,
    );
  }

  revokeOtherSessions(): Observable<{ ok: boolean }> {
    return this.http.delete<{ ok: boolean }>('/api/auth/sessions/others');
  }

  summary(): Observable<ProfileSummary> {
    return this.http.get<ProfileSummary>('/api/profile/summary');
  }

  payments(limit = 30): Observable<PaymentHistoryItem[]> {
    return this.http.get<PaymentHistoryItem[]>('/api/profile/payments', {
      params: new HttpParams().set('limit', limit),
    });
  }

  /** نمایش دوبارهٔ رسید یک خرید فروشگاهی */
  paymentReceipt(paymentId: string): Observable<Receipt> {
    return this.http.get<Receipt>(`/api/profile/payments/${paymentId}/receipt`);
  }

  /** @param wallet `personal` = تاریخچهٔ کیف پول شخصی */
  walletTransactions(
    cursor?: string,
    wallet?: 'personal',
  ): Observable<WalletTransactionPage> {
    let params = new HttpParams();
    if (cursor) params = params.set('cursor', cursor);
    if (wallet) params = params.set('wallet', wallet);
    return this.http.get<WalletTransactionPage>(
      '/api/profile/wallet-transactions',
      { params },
    );
  }

  /** پیش‌نمایش «واریز وجه به کارت بانکی»: کل مبلغ و کارت(های) مقصد */
  cardRefundPreview(): Observable<CardRefundPreview> {
    return this.http.get<CardRefundPreview>('/api/upg/card-refunds/preview');
  }

  /** ماندهٔ پرداخت‌های کارتی قبلی و آخرین درخواست‌های بازگشت به کارت */
  cardRefunds(): Observable<CardRefundSummary> {
    return this.http.get<CardRefundSummary>('/api/upg/card-refunds');
  }

  /** واریز کل مبلغ — سرور مبلغ را در همان تراکنش خودش حساب می‌کند */
  requestCardRefund(plan: CardRefundPreview): Observable<CardRefundSummary> {
    const body: CardRefundInput = {
      all: true,
      quotedFee: plan.bankFee,
      quotedAmount: plan.amount,
    };
    return this.http.post<CardRefundSummary>('/api/upg/card-refunds', body);
  }

  /** عکس پروفایل — سرور به WebP مربعی تبدیلش می‌کند و EXIF را دور می‌ریزد */
  uploadAvatar(file: File): Observable<{ avatarUrl: string | null }> {
    const body = new FormData();
    body.append('file', file);
    return this.http.post<{ avatarUrl: string | null }>(
      '/api/profile/avatar',
      body,
    );
  }

  removeAvatar(): Observable<{ avatarUrl: null }> {
    return this.http.delete<{ avatarUrl: null }>('/api/profile/avatar');
  }

  requestPhoneChange(phone: string): Observable<PhoneChangeChallenge> {
    return this.http.post<PhoneChangeChallenge>(
      '/api/auth/phone-change/request',
      { phone },
    );
  }

  updatePhone(
    phone: string,
    requestId: string,
    code: string,
  ): Observable<EmployeeProfile> {
    return this.http.patch<EmployeeProfile>('/api/auth/me', {
      phone,
      requestId,
      code,
    });
  }

  changePassword(
    currentPassword: string,
    newPassword: string,
  ): Observable<{ ok: boolean }> {
    return this.http.post<{ ok: boolean }>('/api/auth/change-password', {
      currentPassword,
      newPassword,
    });
  }
}
