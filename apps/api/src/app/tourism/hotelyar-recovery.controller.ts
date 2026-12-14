import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Injectable,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { IsInt, IsString, MaxLength, Min, MinLength } from 'class-validator';
import { AdminJwtGuard } from '../admin/admin-jwt.guard';
import {
  AdminAccess,
  AnyAdminPermission,
} from '../admin/permissions.decorator';
import { Roles, WRITE_ROLES } from '../admin/roles.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { HotelyarStatusSync } from './hotelyar-status-sync.service';
import { TourismWebhookService } from './tourism-webhook.service';

export class ResolveRefundDto {
  /** مبلغ برگشتی تأییدشده از روی گزارش هتل‌یار (ریال) */
  @IsInt()
  @Min(0)
  refund!: number;

  @IsString()
  @MinLength(3)
  @MaxLength(200)
  note!: string;
}

/**
 * بررسی و بازیابی رزروهای هتل‌یاری که لغوشان به ما نرسیده یا مبلغ برگشتی‌شان
 * نامعلوم مانده.
 *
 * - `GET …/audit` فقط خواندنی است: هیچ نوشتنی در DB نمی‌کند و از هتل‌یار فقط
 *   `report` می‌خواند. اطلاعات شخصی مسافر (نام، کد ملی، موبایل) برنمی‌گردد.
 * - `POST …/sync` همان مسیر همگام‌سازی دوره‌ای را برای یک رزرو اجرا می‌کند
 *   (ادعای اتمی، بدون برگشت مضاعف).
 * - استرداد هتل‌یار پس از استعلام و تأیید در پنل انجام می‌شود.
 *
 * شناسه می‌تواند شمارهٔ پیگیری ما یا شناسهٔ رزرو هتل‌یار باشد.
 */
@Injectable()
export class HotelyarRecoveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: HotelyarStatusSync,
    private readonly webhook: TourismWebhookService,
  ) {}

  async find(ref: string) {
    const booking =
      (await this.prisma.hotelBooking.findUnique({
        where: { referenceNo: ref },
      })) ??
      (await this.prisma.hotelBooking.findFirst({
        where: { provider: 'hy', providerReserveId: ref },
        orderBy: { createdAt: 'desc' },
      }));
    if (!booking) {
      throw new NotFoundException('رزروی با این شناسه پیدا نشد');
    }
    return booking;
  }

  async audit(ref: string) {
    const booking = await this.find(ref);
    const [intent, rows, events] = await Promise.all([
      booking.intentId
        ? this.prisma.paymentIntent.findUnique({
            where: { id: booking.intentId },
            select: {
              status: true,
              amount: true,
              gatewayAmount: true,
              refundedAmount: true,
              completedAt: true,
            },
          })
        : null,
      booking.intentId
        ? this.prisma.transaction.findMany({
            where: {
              intentId: booking.intentId,
              type: { in: ['PURCHASE', 'REFUND'] },
            },
            include: { allocation: { include: { definition: true } } },
            orderBy: { createdAt: 'asc' },
          })
        : [],
      this.prisma.gdsWebhookEvent.findMany({
        where: {
          OR: [
            { bookingId: booking.id },
            ...(booking.providerReserveId
              ? [{ reservationId: booking.providerReserveId }]
              : []),
          ],
        },
        orderBy: { receivedAt: 'asc' },
        select: {
          action: true,
          changeId: true,
          receivedAt: true,
          processedAt: true,
          error: true,
        },
      }),
    ]);

    // خالص هر منبع: خرید منهای برگشت — همان چیزی که UPG برمی‌گرداند
    const sources = new Map<
      string,
      { wallet: string; personal: boolean; paid: bigint; refunded: bigint }
    >();
    for (const row of rows) {
      const entry = sources.get(row.allocationId) ?? {
        wallet: row.allocation.definition.name,
        personal: row.allocation.definition.kind === 'PERSONAL',
        paid: 0n,
        refunded: 0n,
      };
      if (row.type === 'PURCHASE') entry.paid += row.amount;
      else entry.refunded += row.amount;
      sources.set(row.allocationId, entry);
    }

    const provider = await this.sync.syncBooking(booking, false);

    return {
      booking: {
        referenceNo: booking.referenceNo,
        providerReserveId: booking.providerReserveId,
        provider: booking.provider,
        hotelName: booking.hotelName,
        checkin: booking.checkin.toISOString().slice(0, 10),
        nights: booking.nights,
        status: booking.status,
        amount: booking.amount.toString(),
        payable: booking.payable.toString(),
        refundedAmount: booking.refundedAmount?.toString() ?? null,
        refundReviewRequired: booking.refundReviewRequired,
        canceledAt: booking.canceledAt,
        settledAt: booking.settledAt,
        statusNote: booking.statusNote,
      },
      intent: intent && {
        status: intent.status,
        amount: intent.amount.toString(),
        gatewayAmount: intent.gatewayAmount.toString(),
        refundedAmount: intent.refundedAmount.toString(),
        completedAt: intent.completedAt,
      },
      sources: [...sources.values()].map((s) => ({
        wallet: s.wallet,
        personal: s.personal,
        paid: s.paid.toString(),
        refunded: s.refunded.toString(),
      })),
      webhookEvents: events,
      provider,
    };
  }

  async apply(ref: string) {
    const booking = await this.find(ref);
    return this.sync.syncBooking(booking, true);
  }

  async resolve(ref: string, dto: ResolveRefundDto) {
    const booking = await this.find(ref);
    if (booking.provider === 'hy') {
      throw new BadRequestException('برای هتل‌یار از پنل استعلام و استرداد استفاده کنید');
    }
    if (!booking.refundReviewRequired) {
      throw new BadRequestException('این رزرو منتظر بررسی مبلغ برگشتی نیست');
    }
    const refunded = await this.webhook.resolveReview(
      booking.id,
      BigInt(dto.refund),
      dto.note,
    );
    return { referenceNo: booking.referenceNo, refunded: refunded.toString() };
  }
}

@Controller('admin/hotel-bookings')
@UseGuards(AdminJwtGuard)
export class HotelyarRecoveryController {
  constructor(private readonly recovery: HotelyarRecoveryService) {}

  /** فقط خواندنی — DB تغییر نمی‌کند */
  @AnyAdminPermission('bookings:read', 'upg-review:read')
  @Get(':ref/audit')
  audit(@Param('ref') ref: string) {
    return this.recovery.audit(ref);
  }

  @AdminAccess('upg-review')
  @Post(':ref/sync')
  @HttpCode(HttpStatus.OK)
  @Roles(...WRITE_ROLES)
  sync(@Param('ref') ref: string) {
    return this.recovery.apply(ref);
  }

  @AdminAccess('upg-review')
  @Post(':ref/resolve-refund')
  @HttpCode(HttpStatus.OK)
  @Roles(...WRITE_ROLES)
  resolve(@Param('ref') ref: string, @Body() dto: ResolveRefundDto) {
    return this.recovery.resolve(ref, dto);
  }
}
