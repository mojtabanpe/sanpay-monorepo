import { HotelBooking } from '../../generated/prisma/client';
import { GrsReserveDetails } from './providers/eghamat24/grs.types';
import { providerBookingDisabled } from './provider-booking';

export function egLive() {
  return (
    process.env.GRS_MODE === 'live' &&
    process.env.GDS_MODE === 'live' &&
    !providerBookingDisabled()
  );
}

export function matchesEg(b: HotelBooking, d: GrsReserveDetails) {
  return (
    b.provider === 'eg' &&
    !!b.providerReserveId &&
    d.confirmation_code === b.providerReserveId &&
    (d.agency_confirmation_code == null ||
      d.agency_confirmation_code === b.referenceNo) &&
    Number.isSafeInteger(d.total_sales_price) &&
    d.total_sales_price > 0 &&
    BigInt(d.total_sales_price) === b.amount &&
    (b.payable == null || b.payable === b.amount)
  );
}

export function egPenalty(b: HotelBooking, d: GrsReserveDetails) {
  const fee = d.total_canellation_fee;
  if (
    !matchesEg(b, d) ||
    fee == null ||
    !Number.isSafeInteger(fee) ||
    fee < 0 ||
    BigInt(fee) > b.amount
  )
    return null;
  return BigInt(fee);
}
