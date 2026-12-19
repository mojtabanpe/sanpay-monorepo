import { employeeHotelCode } from '../providers/provider-id';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  StreamableFile,
} from '@nestjs/common';
import { FlightBookingReceipt, FlightLeg } from '@sanpay/models';
import { PrismaService } from '../../prisma/prisma.service';
import { FlightsService } from '../flights/flights.service';
import {
  RenderedVoucher,
  VoucherDocument,
  renderVoucherPdf,
} from './voucher-pdf';

const DATE = new Intl.DateTimeFormat('fa-IR-u-ca-persian-nu-latn', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  timeZone: 'UTC',
});
const ISSUED = new Intl.DateTimeFormat('fa-IR-u-ca-persian-nu-latn', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: 'Asia/Tehran',
});
const NUMBER = new Intl.NumberFormat('en-US');

/** «23 آذر 1405» — تاریخ بدون ساعت (YYYY-MM-DD یا ISO) */
export function persianDate(value: string | Date): string {
  const iso =
    typeof value === 'string' ? value.slice(0, 10) : value.toISOString();
  return DATE.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
}

export function rial(amount: number | bigint): string {
  return `${NUMBER.format(amount)} ریال`;
}

/** فقط رزرو قطعی سند دارد */
export const HOTEL_VOUCHER_STATUSES = new Set(['CONFIRMED']);
export const FLIGHT_TICKET_STATUSES = new Set(['CONFIRMED']);

export interface VoucherFile extends RenderedVoucher {
  fileName: string;
}

@Injectable()
export class VoucherService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flights: FlightsService,
  ) {}

  async hotelVoucher(employeeId: string, id: string): Promise<VoucherFile> {
    const booking = await this.prisma.hotelBooking.findFirst({
      where: { id, employeeId },
      select: {
        referenceNo: true,
        providerReserveId: true,
        status: true,
        hotelName: true,
        roomType: true,
        checkin: true,
        nights: true,
        guestName: true,
        amount: true,
      },
    });
    if (!booking) throw new NotFoundException('رزرو پیدا نشد');
    if (!HOTEL_VOUCHER_STATUSES.has(booking.status))
      throw new ConflictException('رسید فقط برای رزرو قطعی‌شده صادر می‌شود');
    const document = hotelVoucherDocument(booking);
    return {
      ...(await renderVoucherPdf(document)),
      fileName: document.fileName,
    };
  }

  async flightTicket(employeeId: string, id: string): Promise<VoucherFile> {
    // مالکیت در FlightsService.receipt بررسی می‌شود (where: { id, employeeId })
    const receipt = await this.flights.receipt(employeeId, id);
    if (!FLIGHT_TICKET_STATUSES.has(receipt.status) || !receipt.tickets.length)
      throw new ConflictException('بلیت فقط برای رزرو صادرشده قابل دریافت است');
    const legs = [receipt.offer.departure, receipt.offer.returning].filter(
      (leg): leg is FlightLeg => !!leg,
    );
    const names = new Map<string, string>();
    for (const leg of legs)
      for (const iata of [leg.origin, leg.destination])
        if (!names.has(iata))
          names.set(iata, await this.flights.airportLabel(iata));
    const document = flightTicketDocument(
      receipt,
      (iata) => names.get(iata) ?? iata,
    );
    return {
      ...(await renderVoucherPdf(document)),
      fileName: document.fileName,
    };
  }
}

export function hotelVoucherDocument(booking: {
  referenceNo: string;
  providerReserveId?: string | null;
  hotelName: string;
  roomType: string;
  checkin: Date | string;
  nights: number;
  guestName: string;
  amount: number | bigint;
}): VoucherDocument {
  const checkin =
    typeof booking.checkin === 'string'
      ? booking.checkin.slice(0, 10)
      : booking.checkin.toISOString().slice(0, 10);
  const checkout = new Date(`${checkin}T00:00:00Z`);
  checkout.setUTCDate(checkout.getUTCDate() + booking.nights);
  const code = employeeHotelCode(booking.providerReserveId);
  return {
    title: 'رسید رزرو هتل',
    trackingNo: booking.referenceNo,
    trackingLabel: 'پیگیری صنعت‌پی',
    subject: booking.hotelName,
    rows: [
      ...(code ? [{ label: 'کد پیگیری هتل', value: code }] : []),
      { label: 'نوع اتاق', value: booking.roomType },
      { label: 'تاریخ ورود', value: persianDate(checkin) },
      { label: 'تاریخ خروج', value: persianDate(checkout) },
      { label: 'مدت اقامت', value: `${booking.nights} شب` },
      { label: 'مسافر', value: booking.guestName },
    ],
    amount: rial(booking.amount),
    note: 'لطفاً این رسید را هنگام پذیرش به هتل ارائه دهید.',
    issuedAt: ISSUED.format(new Date()),
    fileName: `sanpay-receipt-${booking.referenceNo}.pdf`,
  };
}

function legLabel(leg: FlightLeg, airport: (iata: string) => string): string {
  return `${airport(leg.origin)} به ${airport(leg.destination)}`;
}

function legWhen(leg: FlightLeg): string {
  const time = leg.departureTime.slice(11, 16);
  return time
    ? `${persianDate(leg.departureTime)} ساعت ${time}`
    : persianDate(leg.departureTime);
}

function legFlight(leg: FlightLeg): string {
  return [
    leg.airlineName || leg.airline,
    leg.flightNumber && `پرواز ${leg.flightNumber}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function flightTicketDocument(
  receipt: Pick<
    FlightBookingReceipt,
    'id' | 'confirmationCode' | 'offer' | 'tickets' | 'amount'
  >,
  airport: (iata: string) => string,
): VoucherDocument {
  const { departure, returning } = receipt.offer;
  const tracking = receipt.confirmationCode || receipt.id;
  const rows = [
    { label: 'مسیر رفت', value: legLabel(departure, airport) },
    { label: 'زمان پرواز رفت', value: legWhen(departure) },
    { label: 'پرواز رفت', value: legFlight(departure) },
  ];
  if (returning)
    rows.push(
      { label: 'مسیر برگشت', value: legLabel(returning, airport) },
      { label: 'زمان پرواز برگشت', value: legWhen(returning) },
      { label: 'پرواز برگشت', value: legFlight(returning) },
    );
  return {
    title: 'بلیت هواپیما',
    trackingNo: tracking,
    subject: returning
      ? `${legLabel(departure, airport)} · رفت و برگشت`
      : legLabel(departure, airport),
    rows,
    table: {
      title: 'مسافران',
      columns: ['نام مسافر', 'شمارهٔ بلیت', 'PNR'],
      rows: receipt.tickets.map((ticket) => [
        ticket.passengerName,
        ticket.number,
        ticket.pnr,
      ]),
    },
    amount: rial(receipt.amount),
    note: 'لطفاً کارت شناسایی معتبر همراه داشته باشید.',
    issuedAt: ISSUED.format(new Date()),
    fileName: `sanpay-ticket-${tracking}.pdf`,
  };
}

/** StreamableFile، نه Buffer خام — Nest یک Buffer را JSON می‌کند */
export function pdfFile(pdf: Buffer, fileName: string): StreamableFile {
  return new StreamableFile(pdf, {
    type: 'application/pdf',
    disposition: `attachment; filename="${fileName.replace(/[^\w.-]/g, '_')}"`,
    length: pdf.length,
  });
}
