import { Injectable } from '@nestjs/common';
import {
  PaymentHistoryItem,
  ProfileSummary,
  WalletTransactionPage,
} from '@sanpay/models';
import {
  PERSONAL_WALLET_LABEL,
  WELFARE_DEFINITION,
} from '../upg/personal-wallet';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class ProfileService {
  constructor(private readonly prisma: PrismaService) {}

  /** خلاصهٔ اعتبار و خرید — کارت بالای صفحهٔ پروفایل */
  async summary(employeeId: string): Promise<ProfileSummary> {
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

    const [allocations, monthAggregate, paymentCount] = await Promise.all([
      this.prisma.walletAllocation.findMany({
        where: {
          employeeId,
          isActive: true,
          expiresAt: { gt: now },
          definition: { ...WELFARE_DEFINITION, isActive: true },
        },
        select: { cap: true, spent: true, expiresAt: true },
        orderBy: { expiresAt: 'asc' },
      }),
      this.prisma.payment.aggregate({
        where: { employeeId, createdAt: { gte: monthStart } },
        _sum: { amount: true },
      }),
      this.prisma.payment.count({ where: { employeeId } }),
    ]);

    const live = allocations.filter((a) => a.cap - a.spent > 0n);

    return {
      totalRemaining: live.reduce((sum, a) => sum + Number(a.cap - a.spent), 0),
      walletCount: live.length,
      // allocations از قبل بر اساس expiresAt مرتب است
      nextExpiry: live[0]?.expiresAt.toISOString() ?? null,
      spentThisMonth: Number(monthAggregate._sum.amount ?? 0n),
      paymentCount,
    };
  }

  async walletTransactions(
    employeeId: string,
    cursor?: string,
    /** `personal` = تاریخچهٔ کیف شخصی (شارژ از کارت، خرید، واریز به کارت، برگشت) */
    wallet: 'welfare' | 'personal' = 'welfare',
  ): Promise<WalletTransactionPage> {
    const rows = await this.prisma.transaction.findMany({
      where: {
        employeeId,
        allocation: {
          definition:
            wallet === 'personal' ? { kind: 'PERSONAL' } : WELFARE_DEFINITION,
        },
        // شارژ کیف‌پولی که حذف یا غیرفعال شده و کارمند هیچ‌وقت از آن خرج نکرده
        // برایش معنایی ندارد — فقط اعتباری را نشان می‌دهد که دیگر وجود ندارد.
        NOT: {
          type: 'TOPUP',
          allocation: {
            OR: [
              { isActive: false },
              { definition: { isActive: false } },
              { definition: { deletedAt: { not: null } } },
            ],
            transactions: { none: { type: { not: 'TOPUP' } } },
          },
        },
      },
      include: {
        allocation: { select: { definition: { select: { name: true } } } },
        store: { select: { name: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 31,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, 30).map((row) => ({
      id: row.id,
      allocationId: row.allocationId,
      walletName:
        wallet === 'personal'
          ? PERSONAL_WALLET_LABEL
          : row.allocation.definition.name,
      type: row.type,
      direction:
        row.type === 'TOPUP' || row.type === 'REFUND'
          ? ('credit' as const)
          : ('debit' as const),
      amount: Number(row.amount),
      createdAt: row.createdAt.toISOString(),
      note: row.note,
      storeName: row.store?.name ?? null,
    }));
    return {
      items,
      nextCursor: rows.length > 30 ? items[items.length - 1].id : null,
    };
  }

  /** تاریخچهٔ خرید کارمند — جدیدترین اول */
  async payments(
    employeeId: string,
    limit = 30,
  ): Promise<PaymentHistoryItem[]> {
    const payments = await this.prisma.payment.findMany({
      where: { employeeId },
      include: {
        store: { select: { name: true } },
        transactions: {
          include: {
            allocation: {
              include: { definition: { select: { name: true, icon: true } } },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 100),
    });

    return payments.map((payment) => ({
      id: payment.id,
      receiptNo: payment.receiptNo,
      storeName: payment.store.name,
      amount: Number(payment.amount),
      createdAt: payment.createdAt.toISOString(),
      lines: payment.transactions.map((transaction) => ({
        allocationId: transaction.allocationId,
        walletName: transaction.allocation.definition.name,
        icon: transaction.allocation.definition.icon,
        amount: Number(transaction.amount),
      })),
    }));
  }
}
