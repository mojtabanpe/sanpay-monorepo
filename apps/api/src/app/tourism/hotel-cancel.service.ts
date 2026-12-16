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
  HotelCancelRequestStatus,
} from '@sanpay/models';
import { SmsService } from '../auth/sms.service';
import {
  hotelCancelRejectedSms,
  hotelCancelRequestedSms,
  notifyEmployeeSms,
} from '../auth/status-sms';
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
};

export function toCancelInfo(
  row: RequestRow | null | undefined,
): BookingCancelRequestInfo | null {
  if (!row) return null;
  return {
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    note: sanitizeEmployeeStatusNote(row.note),
    refundAmount: row.refundAmount === null ? null : Number(row.refundAmount),
  };
}

/**
 * درخواست کنسلی رزرو هتل توسط کارمند.
 *
 * عمداً **هیچ** درخواست کنسلی خودکاری به تأمین‌کننده فرستاده نمی‌شود:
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
  ) {}

  async request(
    employeeId: string,
    bookingId: string,
  ): Promise<BookingCancelRequestInfo> {
    const booking = await this.prisma.hotelBooking.findFirst({
      where: { id: bookingId, employeeId },
      select: {
        id: true,
        status: true,
        checkin: true,
        hotelName: true,
        referenceNo: true,
      },
    });
    if (!booking) throw new NotFoundException('رزرو پیدا نشد');
    if (booking.status !== 'CONFIRMED') {
      throw new ConflictException('فقط رزرو قطعی‌شده را می‌توان کنسل کرد');
    }
    if (booking.checkin.toISOString().slice(0, 10) < tehranToday()) {
      throw new ConflictException('تاریخ ورود گذشته و رزرو قابل کنسلی نیست');
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.hotelBooking.updateMany({
        where: { id: bookingId, employeeId, status: 'CONFIRMED' },
        data: { status: 'CANCEL_REQUESTED' },
      });
      if (claimed.count === 0) {
        throw new ConflictException('وضعیت رزرو تغییر کرده است');
      }
      return tx.hotelCancelRequest.create({
        data: { bookingId, employeeId },
      });
    });
    notifyEmployeeSms(
      this.prisma,
      this.sms,
      employeeId,
      hotelCancelRequestedSms({
        hotelName: booking.hotelName,
        referenceNo: booking.referenceNo,
      }),
    );
    return toCancelInfo(row) as BookingCancelRequestInfo;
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
    if (req.status !== 'PENDING') {
      throw new ConflictException('این درخواست قبلاً تعیین تکلیف شده');
    }
    return req;
  }

  /** تأمین‌کننده کنسلی را پذیرفت: برگشت اتمی `refund` و «کنسل شد» */
  async approve(id: string, adminId: string, refund: number, note: string) {
    const req = await this.pending(id);
    if (req.booking.provider === 'hy') {
      throw new ConflictException('برای هتل‌یار از پنل استعلام و استرداد استفاده کنید');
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
      hotelCancelRejectedSms({
        hotelName: req.booking.hotelName ?? '',
        referenceNo: req.booking.referenceNo ?? '',
      }),
    );
    return { id, status: 'REJECTED' as const };
  }
}
