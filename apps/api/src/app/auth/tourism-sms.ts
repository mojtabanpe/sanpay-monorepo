export const templates = {
  HOTEL_PENDING: [849358],
  HOTEL_CONFIRMED: [122360],
  HOTEL_REJECTED: [538731, 'AMOUNT'],
  HOTEL_CANCEL_REQUESTED: [176134],
  HOTEL_QUOTE: [357669, 'FEE'],
  HOTEL_CANCELED: [642016, 'AMOUNT'],
  HOTEL_CANCEL_REJECTED: [217728],
  FLIGHT_CONFIRMED: [294522],
  FLIGHT_FAILED: [427929, 'AMOUNT'],
  FLIGHT_CANCEL_REQUESTED: [796195],
  FLIGHT_QUOTE: [970206, 'FEE'],
  FLIGHT_CANCELED: [431718, 'AMOUNT'],
  FLIGHT_CANCEL_REJECTED: [267169],
} as const;
type Event = keyof typeof templates;
export interface TourismNotice {
  event: Event;
  ref: string;
  amount?: bigint | number;
}
export function tourismSms(
  event: Event,
  ref: string,
  amount?: bigint | number,
): TourismNotice {
  return { event, ref, amount };
}
export function verifyPayload({ event, ref, amount }: TourismNotice) {
  const [fallback, name] = templates[event];
  const raw =
    process.env[`SMSIR_${event}_TEMPLATE_ID`]?.trim() || String(fallback);
  const templateId = Number(raw);
  if (
    !/^\d+$/.test(raw) ||
    !Number.isSafeInteger(templateId) ||
    templateId <= 0
  )
    return null;
  const value = ref?.trim().slice(-24);
  if (!value || !/^[a-zA-Z0-9._/-]+$/.test(value)) return null;
  const parameters = [{ name: 'REF', value }];
  if (name) {
    if (
      amount == null ||
      (typeof amount === 'number' && !Number.isSafeInteger(amount)) ||
      amount < 0
    )
      return null;
    // Plain digits (no thousand separators): a safe integer is at most 19
    // digits, so `… ریال` stays within the 25-char Verify limit and the SMS
    // is never silently dropped over formatting.
    const cost = String(amount) + ' ریال';
    if (cost.length >= 25) return null;
    parameters.push({ name, value: cost });
  }
  return { templateId, parameters };
}
