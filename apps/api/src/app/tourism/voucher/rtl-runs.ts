/**
 * چیدمان راست‌به‌چپ برای PDF.
 *
 * fontkit حروف فارسی را شکل می‌دهد و ترتیب گلیف‌های یک «اجرا» با خط عربی را
 * برعکس می‌کند؛ ولی دو کار را خودش درست انجام نمی‌دهد:
 *   ۱. رقم‌های فارسی (U+06F0..) را هم جزو خط عربی می‌شمارد و «۱۲۳» را «۳۲۱» می‌چیند؛
 *   ۲. pdfkit هنگام شکستن سطر کلمه‌ها را چپ‌به‌راست کنار هم می‌گذارد.
 *
 * پس متن هر سطر را خودمان به اجراهای راست‌به‌چپ (فارسی) و چپ‌به‌راست (رقم و
 * لاتین) تقسیم می‌کنیم و هر اجرا را جداگانه از لبهٔ راست به چپ می‌نشانیم.
 * رقم‌ها اسکی می‌شوند؛ فونت Vazirmatn-FD آن‌ها را با شکل فارسی رسم می‌کند.
 */

export interface TextRun {
  text: string;
  rtl: boolean;
}

const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

/** رقم فارسی/عربی → اسکی (شکل فارسی را فونت FD می‌دهد) */
export function asciiDigits(value: string): string {
  return value.replace(/[۰-۹٠-٩]/g, (digit) => {
    const persian = PERSIAN_DIGITS.indexOf(digit);
    return String(persian >= 0 ? persian : ARABIC_DIGITS.indexOf(digit));
  });
}

/** حرف یا علامت با جهت قوی راست‌به‌چپ (خط عربی/فارسی، به‌جز رقم و جداکنندهٔ عدد) */
const RTL = /[\u0590-\u065F\u066D-\u06EF\u06FA-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
/** جهت قوی چپ‌به‌راست: رقم و حرف لاتین */
const LTR = /[0-9A-Za-z\u00C0-\u024F]/;
/** حرف واقعی عربی/فارسی — اجرایی که هیچ‌کدام را ندارد fontkit برعکسش نمی‌کند */
const LETTER = /[\u0620-\u064A\u066E-\u06D3\u06FA-\u06FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

type Kind = 'R' | 'L' | 'N';

function kind(char: string): Kind {
  if (LTR.test(char)) return 'L';
  if (RTL.test(char)) return 'R';
  return 'N';
}

/**
 * اجراهای یک سطر به ترتیب منطقی. در پاراگراف راست‌به‌چپ، اجرای اول منطقی
 * راست‌ترین اجرای دیداری است؛ پس رسم به همین ترتیب، از لبهٔ راست به چپ.
 *
 * نویسه‌های خنثی (فاصله، «/»، «:»، «,»…) بین دو نویسهٔ چپ‌به‌راست جزو همان
 * اجرای چپ‌به‌راست‌اند («1405/09/23»، «12:30»، «IR 452») و بقیه جهت پاراگراف
 * (راست‌به‌چپ) را می‌گیرند.
 */
export function rtlRuns(input: string): TextRun[] {
  const text = asciiDigits(input);
  const chars = [...text];
  const kinds = chars.map(kind);

  // خنثی بین دو L → L؛ بقیهٔ خنثی‌ها → R
  for (let i = 0; i < kinds.length; i++) {
    if (kinds[i] !== 'N') continue;
    let j = i;
    while (j < kinds.length && kinds[j] === 'N') j++;
    const before = i > 0 ? kinds[i - 1] : 'R';
    const after = j < kinds.length ? kinds[j] : 'R';
    const resolved: Kind = before === 'L' && after === 'L' ? 'L' : 'R';
    for (let k = i; k < j; k++) kinds[k] = resolved;
    i = j - 1;
  }

  const runs: TextRun[] = [];
  for (let i = 0; i < chars.length; i++) {
    const rtl = kinds[i] === 'R';
    const last = runs[runs.length - 1];
    if (last && last.rtl === rtl) last.text += chars[i];
    else runs.push({ text: chars[i], rtl });
  }
  return runs;
}

const MIRROR: Record<string, string> = {
  '(': ')',
  ')': '(',
  '[': ']',
  ']': '[',
  '{': '}',
  '}': '{',
  '«': '»',
  '»': '«',
  '<': '>',
  '>': '<',
};

/**
 * قطعه‌های قابل رسم یک اجرا به ترتیب منطقی. pdfkit متن را کلمه‌به‌کلمه به
 * fontkit می‌دهد و کلمه‌ها را چپ‌به‌راست می‌چیند؛ پس اجرای راست‌به‌چپ را
 * خودمان به کلمه و فاصله می‌شکنیم و هر کلمه را جدا از راست به چپ می‌نشانیم.
 * اجرای چپ‌به‌راست یک قطعه است.
 */
export function runPieces(run: TextRun): string[] {
  if (!run.rtl) return [run.text];
  return run.text.match(/\s+|\S+/g) ?? [];
}

/**
 * متنی که باید به fontkit داده شود تا همان ترتیب دیداری درست را بدهد.
 * در جهت راست‌به‌چپ پرانتز و گیومه آینه می‌شوند. قطعهٔ راست‌به‌چپی که حرف
 * فارسی ندارد (مثلاً «-» یا «:») را fontkit برعکس نمی‌کند؛ این‌جا خودمان
 * برعکسش می‌کنیم.
 */
export function glyphText(piece: string, rtl: boolean): string {
  if (!rtl) return piece;
  const mirrored = [...piece].map((char) => MIRROR[char] ?? char);
  return LETTER.test(piece) ? mirrored.join('') : mirrored.reverse().join('');
}
