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

// GRS v1.18.4 pp. 56–57: use a complete set of room totals only
// when the reservation total is absent. A missing fee never means free.
export function egPenalty(b: HotelBooking, d: GrsReserveDetails) {
  if (!matchesEg(b, d)) return null;
  const valid = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  const legacy = d.total_canellation_fee;
  const canonical = d.total_cancellation_fee;
  if (legacy != null && canonical != null && legacy !== canonical) return null;
  const total = legacy ?? canonical;
  if (total != null) {
    return valid(total) && BigInt(total) <= b.amount ? BigInt(total) : null;
  }
  if (!Array.isArray(d.rooms) || !d.rooms.length) return null;
  let sum = 0n;
  for (const room of d.rooms) {
    const fee = room?.total_cancellation_fee;
    if (!valid(fee)) return null;
    sum += BigInt(fee);
    if (sum > b.amount) return null;
  }
  return sum;
}
