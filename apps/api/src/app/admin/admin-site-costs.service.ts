import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  SiteCostListResponse,
  SiteCost,
  SiteCostSummary,
  CreateSiteCostInput,
  UpdateSiteCostInput,
} from '@sanpay/models';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

type SiteCostRecord = Prisma.SiteCostGetPayload<object>;

/** اعتبارسنجی تاریخ تقویمی واقعی — بدون وابستگی به ساعت سرور */
function assertCalendarDate(value: string, field: string): Date {
  const date = new Date(`${value}T12:00:00Z`);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new BadRequestException(`${field} معتبر نیست`);
  }
  return date;
}

function toRow(record: SiteCostRecord): SiteCost {
  return {
    id: record.id,
    title: record.title,
    description: record.description,
    period: record.period,
    amount: Number(record.amount),
    workDate: record.workDate.toISOString(),
    status: record.status,
    paidAt: record.paidAt ? record.paidAt.toISOString() : null,
    note: record.note,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

/**
 * «هزینه‌های سایت» (دورهٔ تضمین/پشتیبانی) — فقط SUPER_ADMIN.
 * ثبت CREATE/UPDATE/DELETE در AdminAuditLog به‌صورت خودکار توسط تریگر
 * capture_admin_write انجام می‌شود (حوزهٔ auditScope در AdminAuditInterceptor).
 */
@Injectable()
export class AdminSiteCostsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    query: { period?: 'WARRANTY' | 'SUPPORT'; status?: 'UNPAID' | 'PAID' } = {},
  ): Promise<SiteCostListResponse> {
    const where: Prisma.SiteCostWhereInput = {};
    if (query.period) where.period = query.period;
    if (query.status) where.status = query.status;

    const [items, summary] = await Promise.all([
      this.prisma.siteCost.findMany({
        where,
        orderBy: [{ workDate: 'desc' }, { createdAt: 'desc' }],
      }),
      this.summary(),
    ]);
    return { items: items.map(toRow), summary };
  }

  /** کارت‌های خلاصه — روی همهٔ رکوردها، مستقل از فیلتر فهرست */
  async summary(): Promise<SiteCostSummary> {
    const groups = await this.prisma.siteCost.groupBy({
      by: ['status'],
      _sum: { amount: true },
      _count: { _all: true },
    });
    let totalAmount = 0;
    let paidAmount = 0;
    let count = 0;
    for (const group of groups) {
      const amount = Number(group._sum.amount ?? 0);
      totalAmount += amount;
      count += group._count._all;
      if (group.status === 'PAID') paidAmount += amount;
    }
    return {
      totalAmount,
      paidAmount,
      unpaidAmount: totalAmount - paidAmount,
      count,
    };
  }

  async create(input: CreateSiteCostInput): Promise<SiteCost> {
    const workDate = assertCalendarDate(input.workDate, 'تاریخ انجام کار');
    const record = await this.prisma.siteCost.create({
      data: {
        title: input.title.trim(),
        description: input.description?.trim() || null,
        period: input.period ?? 'WARRANTY',
        amount: BigInt(input.amount),
        workDate,
        status: 'UNPAID',
        note: input.note?.trim() || null,
      },
    });
    return toRow(record);
  }

  async update(id: string, input: UpdateSiteCostInput): Promise<SiteCost> {
    const existing = await this.mustGet(id);
    const data: Prisma.SiteCostUpdateInput = {};
    if (input.title !== undefined) data.title = input.title.trim();
    if (input.description !== undefined)
      data.description = input.description?.trim() || null;
    if (input.period !== undefined) data.period = input.period;
    if (input.amount !== undefined) data.amount = BigInt(input.amount);
    if (input.workDate !== undefined)
      data.workDate = assertCalendarDate(input.workDate, 'تاریخ انجام کار');
    if (input.note !== undefined) data.note = input.note?.trim() || null;
    if (input.status !== undefined) {
      data.status = input.status;
      // تاریخ تسویه با وضعیت پرداخت گره خورده است و دستی set نمی‌شود
      data.paidAt =
        input.status === 'PAID' ? (existing.paidAt ?? new Date()) : null;
    }

    const record = await this.prisma.siteCost.update({ where: { id }, data });
    return toRow(record);
  }

  async remove(id: string): Promise<{ ok: boolean }> {
    await this.mustGet(id);
    await this.prisma.siteCost.delete({ where: { id } });
    return { ok: true };
  }

  private async mustGet(id: string): Promise<SiteCostRecord> {
    const record = await this.prisma.siteCost.findUnique({ where: { id } });
    if (!record) throw new NotFoundException('هزینهٔ سایت یافت نشد');
    return record;
  }
}
