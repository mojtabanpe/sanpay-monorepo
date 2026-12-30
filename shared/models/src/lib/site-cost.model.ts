/**
 * «هزینه‌های سایت» — کارهای پولی دورهٔ تضمین و پشتیبانی.
 * فقط `SUPER_ADMIN` به این بخش دسترسی دارد. همهٔ مبالغ ریال واعداد صحیح‌اند؛
 * تاریخ‌ها ISO string.
 */

export type SiteCostPeriod = 'WARRANTY' | 'SUPPORT';
export type SiteCostPaymentStatus = 'UNPAID' | 'PAID';

export const SITE_COST_PERIODS: SiteCostPeriod[] = ['WARRANTY', 'SUPPORT'];
export const SITE_COST_STATUSES: SiteCostPaymentStatus[] = ['UNPAID', 'PAID'];

export interface SiteCost {
  id: string;
  title: string;
  description: string | null;
  period: SiteCostPeriod;
  /** مبلغ به ریال */
  amount: number;
  /** تاریخ انجام کار — ISO */
  workDate: string;
  status: SiteCostPaymentStatus;
  paidAt: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

/** کارت‌های خلاصهٔ بالای صفحهٔ هزینه‌های سایت (همهٔ رکوردها، نه فقط فیلترشده‌ها) */
export interface SiteCostSummary {
  totalAmount: number;
  paidAmount: number;
  unpaidAmount: number;
  count: number;
}

export interface SiteCostListResponse {
  items: SiteCost[];
  summary: SiteCostSummary;
}

export interface CreateSiteCostInput {
  title: string;
  description?: string;
  period?: SiteCostPeriod;
  /** ریال — عدد صحیح غیرمنفی */
  amount: number;
  /** تاریخ انجام کار — YYYY-MM-DD */
  workDate: string;
  note?: string;
}

export interface UpdateSiteCostInput {
  title?: string;
  description?: string | null;
  period?: SiteCostPeriod;
  amount?: number;
  workDate?: string;
  status?: SiteCostPaymentStatus;
  note?: string | null;
}
