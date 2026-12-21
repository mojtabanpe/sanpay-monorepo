import { tourismSms } from '../auth/tourism-sms';
import { Interval } from '@nestjs/schedule';
import {
  HotelBooking,
  HotelCancelRequest,
} from '../../generated/prisma/client';
import { GrsClient, GrsReserveDetails } from './providers/eghamat24/grs.types';
import { egLive, egPenalty, matchesEg } from './eg-reservation';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  AdminHotelCancelRequest,
  BookingCancelRequestInfo,
  HOTEL_CANCEL_DELAY_MS,
  HOTEL_CANCEL_DELAY_MESSAGE,
  HotelCancelRequestStatus,
} from '@sanpay/models';
import { SmsService } from '../auth/sms.service';
import { notifyEmployeeSms } from '../auth/status-sms';
import { PrismaService } from '../prisma/prisma.service';
import { sanitizeEmployeeStatusNote } from './providers/provider-id';
import { TourismWebhookService } from './tourism-webhook.service';

const PROVIDER_NAMES: Record<string, string> = {
  hy: 'هتل‌یار',
  eg: 'اقامت۲۴',
};

/** امروزِ تهران به‌صورت `YYYY-MM-DD` */
export function tehranToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

type RequestRow = {
  status: HotelCancelRequestStatus;
  createdAt: Date;
  decidedAt: Date | null;
  note: string | null;
  refundAmount: bigint | null;
  providerPhase?: string | null;
  penalty?: bigint | null;
};

export function toCancelInfo(
  row: RequestRow | null | undefined,
): BookingCancelRequestInfo | null {
  if (!row) return null;
  return {
    status: row.status,
    ...(row.status === 'PENDING' && row.providerPhase && { autoUpdate: true }),
    ...(row.status === 'PENDING' &&
      row.providerPhase === 'QUOTE' &&
      row.penalty != null && { penalty: Number(row.penalty) }),
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    note: sanitizeEmployeeStatusNote(row.note),
    refundAmount: row.refundAmount === null ? null : Number(row.refundAmount),
  };
}

/**
 * درخواست کنسلی رزرو هتل توسط کارمند.
 *
 * درخواست‌های خودکار فقط پس از تطبیق جریمه و پاسخ قطعی بسته می‌شوند. در مسیر دستی،
 * پشتیبانی با تأمین‌کننده هماهنگ می‌کند و نتیجه را در داشبورد ثبت می‌کند.
 * - تأیید → برگشت اتمی پول از همان مسیر webhook (`cancelRequested`) و «کنسل شد».
 * - رد → رزرو به CONFIRMED برمی‌گردد و درخواست «باطل شد».
 * برای هتل‌یار فقط پنل استعلام و استرداد، پس از استعلام قطعی و تأیید ادمین، درخواست را می‌بندد.
 */
@Injectable()
export class HotelCancelService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly webhook: TourismWebhookService,
    @Optional() private readonly sms?: SmsService,
    @Optional() private readonly grs?: GrsClient,
  ) {}

  async request(
    employeeId: string,
    bookingId: string,
  ): Promise<BookingCancelRequestInfo> {
    const booking = await this.prisma.hotelBooking.findFirst({
      where: { id: bookingId, employeeId },
    });
    if (!booking) throw new NotFoundException('رزرو پیدا نشد');
    if (booking.status !== 'CONFIRMED') {
      throw new ConflictException('فقط رزرو قطعی‌شده را می‌توان کنسل کرد');
    }
    if (Date.now() < booking.createdAt.getTime() + HOTEL_CANCEL_DELAY_MS) {
      throw new ConflictException(HOTEL_CANCEL_DELAY_MESSAGE);
    }
    if (booking.checkin.toISOString().slice(0, 10) < tehranToday()) {
      throw new ConflictException('تاریخ ورود گذشته و رزرو قابل کنسلی نیست');
    }
    if (
      booking.provider === 'eg' &&
      process.env.GRS_MODE === 'live' &&
      !egLive()
    )
      throw new ConflictException('کنسلی در این محیط غیرفعال است');
    const automatic = booking.provider === 'eg' && egLive();
    if (
      automatic &&
      (!booking.providerReserveId ||
        !this.grs ||
        booking.refundReviewRequired ||
        booking.settledAt)
    )
      throw new ConflictException('رزرو نیاز به بررسی پشتیبانی دارد');
    const row = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.hotelBooking.updateMany({
        where: {
          id: bookingId,
          employeeId,
          status: 'CONFIRMED',
          ...(automatic && {
            refundedAmount: null,
            settledAt: null,
            refundReviewRequired: false,
          }),
        },
        data: { status: 'CANCEL_REQUESTED' },
      });
      if (claimed.count === 0) {
        throw new ConflictException('وضعیت رزرو تغییر کرده است');
      }
      return tx.hotelCancelRequest.create({
        data: {
          bookingId,
          employeeId,
          ...(automatic && { providerPhase: 'SENT' }),
        },
      });
    });
    notifyEmployeeSms(
      this.prisma,
      this.sms,
      employeeId,
      tourismSms('HOTEL_CANCEL_REQUESTED', booking.referenceNo),
    );
    if (automatic && this.grs && booking.providerReserveId) {
      // Never replay a POST after an uncertain response. Poll details instead.
      const d = await this.grs
        .cancel(booking.providerReserveId)
        .catch(() => null);
      if (d) await this.reconcile(row, booking, d);
      return toCancelInfo(
        await this.prisma.hotelCancelRequest.findUniqueOrThrow({
          where: { id: row.id },
        }),
      ) as BookingCancelRequestInfo;
    }
    return toCancelInfo(row) as BookingCancelRequestInfo;
  }

  async decide(
    employeeId: string,
    id: string,
    accept: unknown,
    penalty: unknown,
    createdAt: unknown,
  ) {
    if (
      !egLive() ||
      !this.grs ||
      typeof accept !== 'boolean' ||
      typeof penalty !== 'number' ||
      !Number.isSafeInteger(penalty)
    )
      throw new BadRequestException('درخواست نامعتبر است');
    const row = await this.prisma.hotelCancelRequest.findFirst({
      where: {
        bookingId: id,
        employeeId,
        status: 'PENDING',
        providerPhase: 'QUOTE',
        penalty: BigInt(penalty),
        booking: {
          employeeId,
          status: 'CANCEL_REQUESTED',
          provider: 'eg',
          refundedAmount: null,
          settledAt: null,
          refundReviewRequired: false,
        },
      },
      include: { booking: true },
    });
    const code = row?.booking.providerReserveId;
    if (!row || !code || row.createdAt.toISOString() !== createdAt)
      throw new ConflictException('درخواست تغییر کرده است');
    const fresh = await this.grs.reserveDetails(code).catch(() => null);
    if (
      !fresh ||
      fresh.status !== 'canceling' ||
      egPenalty(row.booking, fresh) !== row.penalty
    ) {
      if (fresh) await this.reconcile(row, row.booking, fresh);
      throw new ConflictException('وضعیت یا جریمه تغییر کرده است');
    }
    const providerPhase = accept ? 'ACCEPT' : 'DECLINE';
    const claim = await this.prisma.hotelCancelRequest.updateMany({
      where: {
        id: row.id,
        status: 'PENDING',
        providerPhase: 'QUOTE',
        penalty: row.penalty,
      },
      data: { providerPhase },
    });
    if (!claim.count) throw new ConflictException('درخواست تغییر کرده است');
    const d = await (
      accept ? this.grs.acceptCancel(code) : this.grs.rejectCancel(code)
    ).catch(() => null);
    if (d) await this.reconcile({ ...row, providerPhase }, row.booking, d);
    return { submitted: true };
  }

  private cursor = '';
  private syncing = false;
  @Interval(30_000)
  async reconcileRequests() {
    if (this.syncing || !egLive() || !this.grs) return;
    this.syncing = true;
    try {
      await this.syncBatch(this.grs);
    } finally {
      this.syncing = false;
    }
  }

  private async syncBatch(grs: GrsClient) {
    const rows = await this.prisma.hotelCancelRequest.findMany({
      where: {
        id: { gt: this.cursor },
        status: 'PENDING',
        providerPhase: { not: null },
        booking: {
          provider: 'eg',
          status: 'CANCEL_REQUESTED',
          refundReviewRequired: false,
          settledAt: null,
        },
      },
      include: { booking: true },
      orderBy: { id: 'asc' },
      take: 50,
    });
    this.cursor = rows.length === 50 ? rows[49].id : '';
    for (const row of rows) {
      const code = row.booking.providerReserveId;
      if (!code) continue;
      const d = await grs.reserveDetails(code).catch(() => null);
      if (d)
        await this.reconcile(row, row.booking, d).catch(() =>
          console.warn('Hotel cancellation reconciliation deferred'),
        );
    }
  }

  private async reconcile(
    row: HotelCancelRequest,
    booking: HotelBooking,
    d: GrsReserveDetails,
  ) {
    if (!matchesEg(booking, d)) return;
    const where = {
      id: row.id,
      status: 'PENDING' as const,
      providerPhase: row.providerPhase,
      penalty: row.penalty,
    };
    const fee = egPenalty(booking, d);
    if (
      d.status === 'canceling' &&
      fee !== null &&
      ['SENT', 'QUOTE'].includes(row.providerPhase ?? '')
    ) {
      if (row.providerPhase === 'QUOTE' && row.penalty === fee) return;
      const changed = await this.prisma.hotelCancelRequest.updateMany({
        where,
        data: { providerPhase: 'QUOTE', penalty: fee },
      });
      if (changed.count)
        notifyEmployeeSms(
          this.prisma,
          this.sms,
          booking.employeeId,
          tourismSms('HOTEL_QUOTE', booking.referenceNo, fee),
        );
    } else if (
      d.status === 'canceled' &&
      fee !== null &&
      ((row.providerPhase === 'ACCEPT' && row.penalty === fee) ||
        (row.providerPhase === 'SENT' && fee === 0n))
    ) {
      const refund = booking.amount - fee;
      await this.webhook.cancelRequested(
        booking.id,
        refund,
        'کنسلی قطعی شد',
        async (tx, amount) => {
          const done = await tx.hotelCancelRequest.updateMany({
            where,
            data: {
              status: 'APPROVED',
              refundAmount: amount,
              decidedAt: new Date(),
            },
          });
          if (!done.count || amount !== refund)
            throw new ConflictException('مغایرت استرداد');
        },
      );
    } else if (
      d.status === 'cancellation_rejected' ||
      (row.providerPhase === 'DECLINE' &&
        ['booked', 'definite'].includes(d.status))
    ) {
      const rejected = await this.prisma.$transaction(async (tx) => {
        const back = await tx.hotelBooking.updateMany({
          where: {
            id: booking.id,
            status: 'CANCEL_REQUESTED',
            refundedAmount: null,
          },
          data: { status: 'CONFIRMED' },
        });
        if (!back.count) return;
        const done = await tx.hotelCancelRequest.updateMany({
          where,
          data: { status: 'REJECTED', decidedAt: new Date() },
        });
        if (!done.count) throw new ConflictException('وضعیت تغییر کرده است');
        return true;
      });
      if (rejected)
        notifyEmployeeSms(
          this.prisma,
          this.sms,
          booking.employeeId,
          tourismSms('HOTEL_CANCEL_REJECTED', booking.referenceNo),
        );
    }
  }

  async adminList(
    status?: HotelCancelRequestStatus,
  ): Promise<AdminHotelCancelRequest[]> {
    const rows = await this.prisma.hotelCancelRequest.findMany({
      where: status ? { status } : {},
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        employee: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            nationalCode: true,
          },
        },
        booking: {
          select: {
            id: true,
            referenceNo: true,
            hotelName: true,
            roomType: true,
            checkin: true,
            nights: true,
            guestName: true,
            amount: true,
            status: true,
            provider: true,
            providerReserveId: true,
          },
        },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      providerPhase: r.providerPhase,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      decidedAt: r.decidedAt?.toISOString() ?? null,
      note: r.note,
      refundAmount: r.refundAmount === null ? null : Number(r.refundAmount),
      employee: {
        id: r.employee.id,
        name: `${r.employee.firstName} ${r.employee.lastName}`.trim(),
        nationalCode: r.employee.nationalCode,
      },
      booking: {
        id: r.booking.id,
        referenceNo: r.booking.referenceNo,
        hotelName: r.booking.hotelName,
        roomType: r.booking.roomType,
        checkin: r.booking.checkin.toISOString().slice(0, 10),
        nights: r.booking.nights,
        guestName: r.booking.guestName,
        amount: Number(r.booking.amount),
        status: r.booking.status,
        provider: r.booking.provider,
        providerName:
          PROVIDER_NAMES[r.booking.provider] ?? String(r.booking.provider),
        providerReserveId: r.booking.providerReserveId,
      },
    }));
  }

  private async pending(id: string) {
    const req = await this.prisma.hotelCancelRequest.findUnique({
      where: { id },
      include: {
        booking: {
          select: {
            provider: true,
            hotelName: true,
            referenceNo: true,
            employeeId: true,
          },
        },
      },
    });
    if (!req) throw new NotFoundException('درخواست پیدا نشد');
    if (req.providerPhase)
      throw new ConflictException('درخواست در حال پیگیری خودکار است');
    if (req.status !== 'PENDING') {
      throw new ConflictException('این درخواست قبلاً تعیین تکلیف شده');
    }
    return req;
  }

  /** تأمین‌کننده کنسلی را پذیرفت: برگشت اتمی `refund` و «کنسل شد» */
  async approve(id: string, adminId: string, refund: number, note: string) {
    const req = await this.pending(id);
    if (req.booking.provider === 'eg' && egLive()) {
      // Legacy manual requests also require a verified terminal provider response.
      const booking = await this.prisma.hotelBooking.findUniqueOrThrow({
        where: { id: req.bookingId },
      });
      const details =
        booking.providerReserveId && this.grs
          ? await this.grs
              .reserveDetails(booking.providerReserveId)
              .catch(() => null)
          : null;
      const fee = details && egPenalty(booking, details);
      if (
        details?.status !== 'canceled' ||
        fee == null ||
        Number(booking.amount - fee) !== refund
      )
        throw new ConflictException('کنسلی قطعی یا مبلغ استرداد تأیید نشد');
    }
    if (req.booking.provider === 'hy') {
      throw new ConflictException(
        'برای هتل‌یار از پنل استعلام و استرداد استفاده کنید',
      );
    }
    if (!Number.isSafeInteger(refund) || refund < 0) {
      throw new BadRequestException('مبلغ برگشتی نامعتبر است');
    }
    const cleanNote = sanitizeEmployeeStatusNote(note) ?? '';
    const refunded = await this.webhook.cancelRequested(
      req.bookingId,
      BigInt(refund),
      cleanNote,
      async (tx, amount) => {
        const done = await tx.hotelCancelRequest.updateMany({
          where: { id, status: 'PENDING' },
          data: {
            status: 'APPROVED',
            refundAmount: amount,
            note: cleanNote,
            decidedById: adminId,
            decidedAt: new Date(),
          },
        });
        if (done.count === 0) {
          throw new ConflictException('این درخواست قبلاً تعیین تکلیف شده');
        }
      },
    );
    return { id, status: 'APPROVED' as const, refunded: Number(refunded) };
  }

  /** تأمین‌کننده کنسلی را نپذیرفت: رزرو قطعی می‌ماند و درخواست «باطل شد» */
  async reject(id: string, adminId: string, note: string) {
    const req = await this.pending(id);
    const cleanNote = sanitizeEmployeeStatusNote(note) ?? '';
    await this.prisma.$transaction(async (tx) => {
      const back = await tx.hotelBooking.updateMany({
        where: { id: req.bookingId, status: 'CANCEL_REQUESTED' },
        data: { status: 'CONFIRMED' },
      });
      if (back.count === 0) {
        throw new ConflictException('وضعیت رزرو تغییر کرده است');
      }
      const done = await tx.hotelCancelRequest.updateMany({
        where: { id, status: 'PENDING' },
        data: {
          status: 'REJECTED',
          note: cleanNote,
          decidedById: adminId,
          decidedAt: new Date(),
        },
      });
      if (done.count === 0) {
        throw new ConflictException('این درخواست قبلاً تعیین تکلیف شده');
      }
    });
    notifyEmployeeSms(
      this.prisma,
      this.sms,
      req.employeeId ?? req.booking.employeeId,
      tourismSms('HOTEL_CANCEL_REJECTED', req.booking.referenceNo ?? ''),
    );
    return { id, status: 'REJECTED' as const };
  }
}
