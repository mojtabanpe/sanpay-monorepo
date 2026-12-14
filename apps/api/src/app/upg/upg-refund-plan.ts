/**
 * منطق خالص تقسیم برگشت یک intent بین منابعش — همان چیزی که
 * `UpgService.refund` اجرا می‌کند و پنل استرداد ادمین پیش‌نمایش می‌دهد.
 * یک تابع برای هر دو، تا پیش‌نمایش و اجرای واقعی هرگز دو جور حساب نکنند.
 */

export interface RefundLedgerRow {
  allocationId: string;
  type: string;
  amount: bigint;
  personal: boolean;
}

export interface RefundSourceNet {
  allocationId: string;
  /** کیف پول شخصی (کارت/درگاه) — بقیه کیف‌های رفاهی مثل گردشگری */
  personal: boolean;
  paid: bigint;
  refunded: bigint;
  /** خالص پرداخت این منبع در همین intent (پرداخت منهای برگشت‌های قبلی) */
  net: bigint;
  /** ترتیب اولین ردیف این منبع در دفتر — برای ترتیب برگشت */
  order: number;
}

export interface RefundPlanLine {
  allocationId: string;
  amount: bigint;
}

/** خالص هر منبع؛ ردیف‌ها باید به ترتیب زمان (createdAt asc) باشند */
export function refundSources(rows: RefundLedgerRow[]): RefundSourceNet[] {
  const net = new Map<string, RefundSourceNet>();
  rows.forEach((row, order) => {
    const entry = net.get(row.allocationId) ?? {
      allocationId: row.allocationId,
      personal: row.personal,
      paid: 0n,
      refunded: 0n,
      net: 0n,
      order,
    };
    if (row.type === 'PURCHASE') {
      entry.paid += row.amount;
      entry.net += row.amount;
    } else {
      entry.refunded += row.amount;
      entry.net -= row.amount;
    }
    net.set(row.allocationId, entry);
  });
  return [...net.values()];
}

/** جمع مانده‌های مثبت — سقف هر برگشت روی این intent */
export function refundAvailable(sources: RefundSourceNet[]): bigint {
  return sources.reduce(
    (sum, entry) => sum + (entry.net > 0n ? entry.net : 0n),
    0n,
  );
}

/**
 * سهم هر منبع از یک برگشت: اول کیف پول شخصی (پول خود کارمند)، بعد
 * کیف‌پول‌های رفاهی از آخرین به اولین. سهم هر منبع حداکثر خالص همان منبع و
 * حداکثر `spent` فعلی تخصیصش است (spent هرگز منفی نمی‌شود).
 */
export function planRefund(
  sources: RefundSourceNet[],
  amount: bigint | 'all',
  spentOf: (allocationId: string) => bigint,
): RefundPlanLine[] {
  const available = refundAvailable(sources);
  let wanted =
    amount === 'all' ? available : amount > available ? available : amount;
  if (wanted <= 0n) return [];

  const ordered = [...sources].sort((a, b) =>
    a.personal !== b.personal ? (a.personal ? -1 : 1) : b.order - a.order,
  );
  const plan: RefundPlanLine[] = [];
  for (const entry of ordered) {
    if (wanted <= 0n) break;
    if (entry.net <= 0n) continue;
    const take = entry.net < wanted ? entry.net : wanted;
    const spent = spentOf(entry.allocationId);
    const back = take > spent ? spent : take;
    if (back <= 0n) continue;
    plan.push({ allocationId: entry.allocationId, amount: back });
    wanted -= back;
  }
  return plan;
}
