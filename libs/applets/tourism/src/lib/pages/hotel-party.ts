import type { ParamMap } from '@angular/router';

export function readParty(q: ParamMap) {
  const adults = Number(q.get('adults') ?? 1);
  const ages = q.get('ages');
  const childAges = ages
    ? ages.split(',').map((a) => (/^\d+$/.test(a) ? Number(a) : NaN))
    : [];
  if (
    !Number.isInteger(adults) ||
    adults < 1 ||
    adults + childAges.length > 10 ||
    childAges.some((a) => !Number.isInteger(a) || a > 11)
  )
    return { adults: 1, childAges: [] as number[] };
  return { adults, childAges };
}

export function partyQuery(p: ReturnType<typeof readParty>) {
  return { adults: p.adults, ages: p.childAges.join(',') || null };
}
