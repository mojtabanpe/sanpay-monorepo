import { Controller, Get, Injectable, Query, UseGuards } from '@nestjs/common';
import {
  AdminCardPayoutPage,
  AdminPersonalTransactionPage,
  CardPayoutState,
  cardPayoutState,
} from '@sanpay/models';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { GatewayRefundStatus, Prisma } from '../../../generated/prisma/client';
import { AdminJwtGuard } from '../../admin/admin-jwt.guard';
import { ListQueryDto } from '../../admin/dto/admin.dto';
import { AdminAccess } from '../../admin/permissions.decorator';
import { Roles, WRITE_ROLES } from '../../admin/roles.decorator';
import { PrismaService } from '../../prisma/prisma.service';

const STATES = [
  'IN_PROGRESS',
  'SUCCEEDED',
  'CREDITED_BACK',
  'NEEDS_REVIEW',
] as const satisfies readonly CardPayoutState[];

const STATUSES_OF: Record<CardPayoutState, GatewayRefundStatus[]> = {
  IN_PROGRESS: ['SUBMITTING', 'PENDING'],
  SUCCEEDED: ['SUCCEEDED'],
  CREDITED_BACK: ['FAILED', 'DENIED'],
  NEEDS_REVIEW: ['UNKNOWN'],
};

export class CardPayoutQueryDto extends ListQueryDto {
  @IsOptional()
  @IsIn(STATES)
  state?: CardPayoutState;
}

export class PersonalTransactionQueryDto extends ListQueryDto {
  @IsOptional()
  @IsUUID('all', { message: 'شناسهٔ کارمند نامعتبر است' })
  employeeId?: string;
}

const PERSONAL_TYPE_LABELS: Record<string, string> = {
  TOPUP: 'افزایش (پرداخت کارتی یا برگشت)',
  PURCHASE: 'خرید',
  WITHDRAWAL: 'واریز به کارت بانکی',
  REFUND: 'استرداد',
  ADJUSTMENT: 'اصلاح دستی',
};

/**
 * «واریز به کارت بانکی» در داشبورد — فقط خواندن. هر درخواست کارمند خودکار
 * اجرا می‌شود (`CardRefundService`)؛ ادمین فقط می‌بیند و پیگیری می‌کند. تنها
 * `UNKNOWN` مثل قبل به «بررسی دستی درگاه» می‌رود. هر ردیف سهم یک پرداخت/کارت است.
 */
@Injectable()
export class CardPayoutAdminService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: CardPayoutQueryDto): Promise<AdminCardPayoutPage> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 30;
    const q = query.q?.trim();
    const where: Prisma.GatewayRefundWhereInput = {
      ...(query.state ? { status: { in: STATUSES_OF[query.state] } } : {}),
      ...(q
        ? {
            employee: {
              OR: [
                { nationalCode: { contains: q } },
                { firstName: { contains: q } },
                { lastName: { contains: q } },
              ],
            },
          }
        : {}),
    };
    const [total, sum, rows] = await Promise.all([
      this.prisma.gatewayRefund.count({ where }),
      this.prisma.gatewayRefund.aggregate({
        where,
        _sum: { amount: true, bankFee: true },
      }),
      this.prisma.gatewayRefund.findMany({
        where,
        include: {
          employee: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              nationalCode: true,
            },
          },
          gatewayPayment: { select: { maskedCard: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return {
      total,
      sumBankFee: Number(sum._sum.bankFee ?? 0n),
      sumAmount: Number(sum._sum.amount ?? 0n),
      items: rows.map((row) => ({
        id: row.id,
        employee: {
          id: row.employee.id,
          name: `${row.employee.firstName} ${row.employee.lastName}`.trim(),
          nationalCode: row.employee.nationalCode,
        },
        amount: Number(row.amount),
        bankFee: Number(row.bankFee),
        payoutId: row.payoutId,
        maskedCard: row.gatewayPayment.maskedCard,
        status: row.status,
        state: cardPayoutState(row.status),
        createdAt: row.createdAt.toISOString(),
        completedAt: row.completedAt?.toISOString() ?? null,
      })),
    };
  }

  /** تراکنش‌های کیف شخصی (PERSONAL) — همهٔ کارمندان یا یک کارمند؛ جدیدترین اول */
  async personalTransactions(
    query: PersonalTransactionQueryDto,
  ): Promise<AdminPersonalTransactionPage> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 30;
    const q = query.q?.trim();
    const where: Prisma.TransactionWhereInput = {
      allocation: { definition: { kind: 'PERSONAL' } },
      ...(query.employeeId ? { employeeId: query.employeeId } : {}),
      ...(q
        ? {
            employee: {
              OR: [
                { nationalCode: { contains: q } },
                { firstName: { contains: q } },
                { lastName: { contains: q } },
              ],
            },
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.transaction.count({ where }),
      this.prisma.transaction.findMany({
        where,
        include: {
          employee: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              nationalCode: true,
            },
          },
          store: { select: { name: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return {
      total,
      items: rows.map((row) => ({
        id: row.id,
        employee: {
          id: row.employee.id,
          name: `${row.employee.firstName} ${row.employee.lastName}`.trim(),
          nationalCode: row.employee.nationalCode,
        },
        type: row.type,
        typeLabel: PERSONAL_TYPE_LABELS[row.type] ?? row.type,
        direction:
          row.type === 'TOPUP' || row.type === 'REFUND' ? 'credit' : 'debit',
        amount: Number(row.amount),
        note: row.note,
        storeName: row.store?.name ?? null,
        intentId: row.intentId,
        gatewayPaymentId: row.gatewayPaymentId,
        gatewayRefundId: row.gatewayRefundId,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }
}

/** فقط ADMIN و SUPER_ADMIN (مثل بخش‌های مالی)؛ هیچ مسیر اجرا یا تغییری ندارد */
@Controller('admin/card-payouts')
@UseGuards(AdminJwtGuard)
@AdminAccess('card-payouts')
@Roles(...WRITE_ROLES)
export class CardPayoutAdminController {
  constructor(private readonly payouts: CardPayoutAdminService) {}

  @Get()
  list(@Query() query: CardPayoutQueryDto) {
    return this.payouts.list(query);
  }

  @Get('personal-transactions')
  personalTransactions(@Query() query: PersonalTransactionQueryDto) {
    return this.payouts.personalTransactions(query);
  }
}
