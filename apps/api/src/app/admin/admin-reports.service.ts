import { Injectable } from '@nestjs/common';
import {
  BookingStatus,
  AdminBookingRow,
  AdminFlightBookingRow,
  AdminOverview,
  AdminPaymentPage,
  FlightBookingStatus,
  FlightOffer,
  FlightPassenger,
  Paginated,
} from '@sanpay/models';
import { PROVIDER_NAMES } from '../tourism/providers/provider-id';
import { WELFARE_DEFINITION } from '../upg/personal-wallet';
import { PrismaService } from '../prisma/prisma.service';
import {
  BookingQueryDto,
  FlightBookingQueryDto,
  PaymentQueryDto,
} from './dto/admin.dto';
import { paymentRowInclude, toPaymentRow } from './payment-row';
import * as ExcelJS from 'exceljs';
import { Prisma } from '../../generated/prisma/client';

@Injectable()
export class AdminReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(): Promise<AdminOverview> {
    const now = new Date();
    const startOfToday = new Date(now);
    startOfToday.setHours(0, 0, 0, 0);
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const since14 = new Date(startOfToday);
    since14.setDate(since14.getDate() - 13);
    const since30 = new Date(startOfToday);
    since30.setDate(since30.getDate() - 29);

    const [
      employeeTotal,
      employeeActive,
      storeTotal,
      storeActive,
      definitionCount,
      allocationStats,
      todayStats,
      monthStats,
      totalStats,
      bookingTotal,
      bookingPending,
      bookingSum,
      dailyPayments,
      topStoreRows,
      recent,
    ] = await Promise.all([
      this.prisma.employee.count({ where: { deletedAt: null } }),
      this.prisma.employee.count({ where: { isActive: true } }),
      this.prisma.store.count({ where: { deletedAt: null } }),
      this.prisma.store.count({ where: { isActive: true } }),
      this.prisma.walletDefinition.count({ where: WELFARE_DEFINITION }),
      this.prisma.walletAllocation.aggregate({
        where: {
          isActive: true,
          expiresAt: { gt: now },
          definition: WELFARE_DEFINITION,
        },
        _count: { _all: true },
        _sum: { cap: true, spent: true },
      }),
      this.prisma.payment.aggregate({
        where: { createdAt: { gte: startOfToday } },
        _count: { _all: true },
        _sum: { amount: true },
      }),
      this.prisma.payment.aggregate({
        where: { createdAt: { gte: startOfMonth } },
        _count: { _all: true },
        _sum: { amount: true },
      }),
      this.prisma.payment.aggregate({
        _count: { _all: true },
        _sum: { amount: true },
      }),
      this.prisma.hotelBooking.count(),
      this.prisma.hotelBooking.count({ where: { status: 'PENDING' } }),
      this.prisma.hotelBooking.aggregate({ _sum: { amount: true } }),
      this.prisma.payment.findMany({
        where: { createdAt: { gte: since14 } },
        select: { amount: true, createdAt: true },
      }),
      this.prisma.payment.groupBy({
        by: ['storeId'],
        where: { createdAt: { gte: since30 } },
        _count: { _all: true },
        _sum: { amount: true },
        orderBy: { _sum: { amount: 'desc' } },
        take: 5,
      }),
      this.prisma.payment.findMany({
        orderBy: { createdAt: 'desc' },
        take: 10,
        include: paymentRowInclude,
      }),
    ]);

    const storeNames = new Map(
      (
        await this.prisma.store.findMany({
          where: { id: { in: topStoreRows.map((row) => row.storeId) } },
          select: { id: true, name: true },
        })
      ).map((store) => [store.id, store.name]),
    );

    // ۱۴ سطل روزانه — روزهای بدون خرید هم باید صفر برگردند تا نمودار پیوسته بماند
    const buckets = new Map<string, { count: number; amount: number }>();
    for (let i = 0; i < 14; i++) {
      const day = new Date(since14);
      day.setDate(day.getDate() + i);
      buckets.set(isoDay(day), { count: 0, amount: 0 });
    }
    for (const payment of dailyPayments) {
      const bucket = buckets.get(isoDay(payment.createdAt));
      if (!bucket) continue;
      bucket.count++;
      bucket.amount += Number(payment.amount);
    }

    const allocatedCap = Number(allocationStats._sum.cap ?? 0n);
    const allocatedSpent = Number(allocationStats._sum.spent ?? 0n);

    return {
      employees: { total: employeeTotal, active: employeeActive },
      stores: { total: storeTotal, active: storeActive },
      wallets: {
        definitions: definitionCount,
        allocations: allocationStats._count._all,
      },
      credit: {
        allocated: allocatedCap,
        spent: allocatedSpent,
        remaining: allocatedCap - allocatedSpent,
      },
      payments: {
        today: {
          count: todayStats._count._all,
          amount: Number(todayStats._sum.amount ?? 0n),
        },
        month: {
          count: monthStats._count._all,
          amount: Number(monthStats._sum.amount ?? 0n),
        },
        total: {
          count: totalStats._count._all,
          amount: Number(totalStats._sum.amount ?? 0n),
        },
      },
      bookings: {
        total: bookingTotal,
        pending: bookingPending,
        amount: Number(bookingSum._sum.amount ?? 0n),
      },
      daily: [...buckets.entries()].map(([date, value]) => ({
        date,
        ...value,
      })),
      topStores: topStoreRows.map((row) => ({
        id: row.storeId,
        name: storeNames.get(row.storeId) ?? '—',
        count: row._count._all,
        amount: Number(row._sum.amount ?? 0n),
      })),
      recentPayments: recent.map(toPaymentRow),
    };
  }

  async payments(query: PaymentQueryDto): Promise<AdminPaymentPage> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const where = this.paymentWhere(query);

    const [summary, payments] = await Promise.all([
      this.prisma.payment.aggregate({
        where,
        _count: { _all: true },
        _sum: { amount: true },
      }),
      this.prisma.payment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: paymentRowInclude,
      }),
    ]);

    return {
      items: payments.map(toPaymentRow),
      total: summary._count._all,
      page,
      pageSize,
      sumAmount: Number(summary._sum.amount ?? 0n),
    };
  }

  async paymentsExcel(query: PaymentQueryDto): Promise<Buffer> {
    const payments = await this.prisma.payment.findMany({
      where: this.paymentWhere(query),
      orderBy: { createdAt: 'desc' },
      include: paymentRowInclude,
    });
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('پرداخت‌ها', {
      views: [{ rightToLeft: true }],
    });
    sheet.columns = [
      { header: 'شماره رسید', key: 'receiptNo', width: 16 },
      { header: 'کارمند', key: 'employee', width: 24 },
      { header: 'کد پرسنلی', key: 'personnelCode', width: 16 },
      { header: 'فروشگاه', key: 'store', width: 24 },
      { header: 'مبلغ (ریال)', key: 'amount', width: 18 },
      { header: 'وضعیت تسویه', key: 'settlement', width: 18 },
      { header: 'کد پیگیری', key: 'followUpCode', width: 18 },
      { header: 'زمان پرداخت', key: 'createdAt', width: 22 },
    ];
    for (const payment of payments.map(toPaymentRow)) {
      sheet.addRow({
        receiptNo: payment.receiptNo,
        employee: payment.employee.name,
        personnelCode: payment.employee.personnelCode,
        store: payment.store.name,
        amount: payment.amount,
        settlement: payment.settlement.status,
        followUpCode: payment.settlement.followUpCode ?? '',
        createdAt: new Date(payment.createdAt),
      });
    }
    const totalRow = sheet.addRow({
      receiptNo: 'جمع کل',
      employee: `${payments.length} پرداخت`,
      amount:
        Number(payments.reduce((sum, payment) => sum + payment.amount, 0n)) *
        10,
    });
    totalRow.font = { bold: true };
    sheet.getRow(1).font = { bold: true };
    sheet.getColumn('amount').numFmt = '#,##0';
    sheet.getColumn('createdAt').numFmt = 'yyyy-mm-dd hh:mm';
    sheet.autoFilter = { from: 'A1', to: 'H1' };
    const content = await workbook.xlsx.writeBuffer();
    return Buffer.from(content);
  }

  private paymentWhere(query: PaymentQueryDto): Prisma.PaymentWhereInput {
    const q = query.q?.trim();
    const settlement = query.settlementStatus;
    const settlementWhere: Prisma.PaymentWhereInput =
      settlement === 'PENDING'
        ? { settlementItemId: null }
        : settlement === 'PROCESSING'
          ? {
              settlementItem: {
                status: {
                  in: ['CREATED', 'SUBMITTED', 'PROCESSING', 'UNKNOWN'],
                },
              },
            }
          : settlement === 'SUCCEEDED' || settlement === 'FAILED'
            ? { settlementItem: { status: settlement } }
            : {};
    return {
      ...(query.storeId ? { storeId: query.storeId } : {}),
      ...(query.employeeId ? { employeeId: query.employeeId } : {}),
      ...(query.companyId ? { employee: { companyId: query.companyId } } : {}),
      ...(query.walletDefinitionId
        ? {
            transactions: {
              some: {
                type: 'PURCHASE' as const,
                allocation: { definitionId: query.walletDefinitionId },
              },
            },
          }
        : {}),
      ...(query.from || query.to
        ? {
            createdAt: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lte: new Date(query.to) } : {}),
            },
          }
        : {}),
      ...settlementWhere,
      ...(q
        ? {
            OR: [
              { receiptNo: { contains: q } },
              {
                employee: {
                  OR: [
                    {
                      firstName: { contains: q, mode: 'insensitive' as const },
                    },
                    { lastName: { contains: q, mode: 'insensitive' as const } },
                    { personnelCode: { contains: q } },
                    { nationalCode: { contains: q } },
                  ],
                },
              },
              {
                store: { name: { contains: q, mode: 'insensitive' as const } },
              },
            ],
          }
        : {}),
    };
  }

  async bookings(query: BookingQueryDto): Promise<Paginated<AdminBookingRow>> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const q = query.q?.trim();

    const where = {
      ...(query.status ? { status: query.status as BookingStatus } : {}),
      ...(q
        ? {
            OR: [
              { referenceNo: { contains: q } },
              { hotelName: { contains: q, mode: 'insensitive' as const } },
              { guestName: { contains: q, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };

    const [total, bookings] = await Promise.all([
      this.prisma.hotelBooking.count({ where }),
      this.prisma.hotelBooking.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { employee: true },
      }),
    ]);

    return {
      items: bookings.map((booking) => ({
        id: booking.id,
        referenceNo: booking.referenceNo,
        providerReserveId: booking.providerReserveId,
        status: booking.status,
        providerName: PROVIDER_NAMES[booking.provider] ?? '',
        hotelName: booking.hotelName,
        roomType: booking.roomType,
        checkin: booking.checkin.toISOString(),
        nights: booking.nights,
        guestName: booking.guestName,
        amount: Number(booking.amount),
        payable: Number(booking.payable),
        refundedAmount:
          booking.refundedAmount === null
            ? null
            : Number(booking.refundedAmount),
        settledAt: booking.settledAt?.toISOString() ?? null,
        createdAt: booking.createdAt.toISOString(),
        employee: {
          id: booking.employee.id,
          name: `${booking.employee.firstName} ${booking.employee.lastName}`,
          personnelCode: booking.employee.personnelCode,
        },
      })),
      total,
      page,
      pageSize,
    };
  }

  async flightBookings(
    query: FlightBookingQueryDto,
  ): Promise<Paginated<AdminFlightBookingRow>> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const q = query.q?.trim();
    const where: Prisma.FlightBookingWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(q
        ? {
            OR: [
              { id: { contains: q } },
              { confirmationCode: { contains: q } },
              {
                employee: {
                  OR: [
                    { firstName: { contains: q, mode: 'insensitive' } },
                    { lastName: { contains: q, mode: 'insensitive' } },
                    { personnelCode: { contains: q } },
                  ],
                },
              },
            ],
          }
        : {}),
    };

    const [total, bookings] = await Promise.all([
      this.prisma.flightBooking.count({ where }),
      this.prisma.flightBooking.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { employee: true, quote: { select: { offer: true } } },
      }),
    ]);

    return {
      items: bookings.map((booking) => {
        const offer = booking.quote.offer as unknown as FlightOffer;
        const passengers = booking.passengers as unknown as FlightPassenger[];
        return {
          id: booking.id,
          confirmationCode: booking.confirmationCode,
          cancelRequestedAt: booking.cancelRequestedAt?.toISOString() ?? null,
          cancelNote: booking.cancelNote,
          status: booking.status as FlightBookingStatus,
          origin: offer.departure.origin,
          destination: offer.departure.destination,
          departureTime: offer.departure.departureTime,
          returnTime: offer.returning?.departureTime ?? null,
          airline: offer.departure.airline,
          airlineName: offer.departure.airlineName,
          flightNumber: offer.departure.flightNumber,
          passengerCount: Array.isArray(passengers) ? passengers.length : 0,
          amount: Number(booking.amount),
          refunded: booking.refunded,
          createdAt: booking.createdAt.toISOString(),
          employee: {
            id: booking.employee.id,
            name: `${booking.employee.firstName} ${booking.employee.lastName}`,
            personnelCode: booking.employee.personnelCode,
          },
        };
      }),
      total,
      page,
      pageSize,
    };
  }
}

function isoDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;
}
