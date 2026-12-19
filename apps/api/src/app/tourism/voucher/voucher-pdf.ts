import { existsSync } from 'node:fs';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import { glyphText, rtlRuns, runPieces } from './rtl-runs';

/** شمارهٔ پیش‌فرض پشتیبانی/پیگیری؛ با `SUPPORT_PHONE` عوض می‌شود */
export const DEFAULT_SUPPORT_PHONE = '09131786770';

export function supportPhone(): string {
  const configured = process.env.SUPPORT_PHONE?.trim();
  return configured || DEFAULT_SUPPORT_PHONE;
}

/**
 * نام تأمین‌کننده‌ها نباید در سند مشتری بیاید. این فهرست آخرین سد است:
 * سازندهٔ رسید اصلاً نام تأمین‌کننده را نمی‌دهد، ولی اگر در دادهٔ دیگری (مثلاً
 * نام اتاق یا توضیح) آمده باشد، این‌جا حذف می‌شود.
 */
export const SUPPLIER_NAME_PATTERNS: readonly RegExp[] = [
  /هتل[‌\s]*یار/g,
  /اقامت[‌\s]*(۲۴|24|٢٤)/g,
  /hotel\s*yar/gi,
  /world\s*gds/gi,
  /eghamat\s*(24)?/gi,
  /grs\s*channel/gi,
  /\bgrs\b/gi,
  /تومن/g,
  /toman\s*pay/gi,
  /\btoman\b/gi,
];

export function stripSupplierNames(value: string): string {
  return SUPPLIER_NAME_PATTERNS.reduce(
    (text, pattern) => text.replace(pattern, ''),
    value,
  )
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export interface VoucherRow {
  label: string;
  value: string;
}

export interface VoucherTable {
  title: string;
  columns: string[];
  rows: string[][];
}

export interface VoucherDocument {
  /** «رسید رزرو هتل» / «بلیت هواپیما» */
  title: string;
  /** شمارهٔ پیگیری صنعت‌پی */
  trackingNo: string;
  trackingLabel?: string;
  /** نام هتل یا مسیر پرواز */
  subject: string;
  rows: VoucherRow[];
  table?: VoucherTable;
  /** «مبلغ کل» */
  amount: string;
  /** یادداشت پایانی (اختیاری) */
  note?: string;
  issuedAt: string;
  fileName: string;
}

export interface RenderedVoucher {
  pdf: Buffer;
  /** همهٔ متن‌هایی که در PDF رسم شد (به ترتیب منطقی)؛ برای آزمون و ممیزی */
  text: string[];
}

export const BRAND = 'صنعت‌پی';

const FONT_FILES = {
  regular: 'Vazirmatn-FD-Regular.ttf',
  bold: 'Vazirmatn-FD-Bold.ttf',
} as const;

/** مسیر فونت در بیلد (dist/apps/api/assets) و در اجرای مستقیم سورس/آزمون */
export function fontPath(file: string): string {
  const candidates = [
    join(__dirname, 'assets', 'fonts', file),
    join(__dirname, '..', '..', '..', 'assets', 'fonts', file),
    join(process.cwd(), 'apps', 'api', 'src', 'assets', 'fonts', file),
    join(process.cwd(), 'dist', 'apps', 'api', 'assets', 'fonts', file),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error(`voucher font not found: ${file}`);
  return found;
}

/**
 * کدهای حرف‌وعددی (PNR، «SP-88231») با فونت لاتین رسم می‌شوند تا رقم‌هایشان
 * لاتین بماند و با حروف قاطی نشود؛ عدد خالص و متن فارسی با Vazirmatn-FD
 * (رقم فارسی).
 */
function pieceFont(piece: string, font: 'regular' | 'bold'): string {
  if (!/[A-Za-z]/.test(piece)) return font;
  return font === 'bold' ? 'Helvetica-Bold' : 'Helvetica';
}

const PAGE = { width: 420, height: 595, margin: 28 };
const INK = '#111827';
const MUTED = '#6b7280';
const LINE = '#e5e7eb';
const BRAND_COLOR = '#0f766e';

/** PDF راست‌به‌چپ رسید/بلیت با فونت فارسی جاسازی‌شده */
export function renderVoucherPdf(
  input: VoucherDocument,
): Promise<RenderedVoucher> {
  const voucher = sanitize(input);
  const doc = new PDFDocument({
    size: [PAGE.width, PAGE.height],
    margin: PAGE.margin,
    info: {
      Title: `Sanpay ${voucher.trackingNo}`,
      Author: 'Sanpay',
      Creator: 'Sanpay',
      Producer: 'Sanpay',
    },
  });
  doc.registerFont('regular', fontPath(FONT_FILES.regular));
  doc.registerFont('bold', fontPath(FONT_FILES.bold));

  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const drawn: string[] = [];
  const right = PAGE.width - PAGE.margin;
  const left = PAGE.margin;

  /** یک سطر راست‌به‌چپ که لبهٔ راستش `edge` است؛ پهنای رسم‌شده را برمی‌گرداند */
  const line = (
    text: string,
    edge: number,
    y: number,
    font: 'regular' | 'bold',
    size: number,
    color = INK,
  ): number => {
    if (!text) return 0;
    drawn.push(text);
    doc.fontSize(size).fillColor(color);
    let x = edge;
    for (const run of rtlRuns(text))
      for (const piece of runPieces(run)) {
        const glyphs = glyphText(piece, run.rtl);
        doc.font(pieceFont(piece, font));
        x -= doc.widthOfString(glyphs);
        if (piece.trim()) doc.text(glyphs, x, y, { lineBreak: false });
      }
    return edge - x;
  };

  const width = (text: string, font: 'regular' | 'bold', size: number) => {
    doc.fontSize(size);
    let sum = 0;
    for (const run of rtlRuns(text))
      for (const piece of runPieces(run)) {
        doc.font(pieceFont(piece, font));
        sum += doc.widthOfString(glyphText(piece, run.rtl));
      }
    return sum;
  };

  /** شکستن کلمه‌ای متن بلند در پهنای `max` (به ترتیب منطقی) */
  const wrap = (
    text: string,
    max: number,
    font: 'regular' | 'bold',
    size: number,
  ): string[] => {
    const words = text.split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let current = '';
    for (const word of words) {
      const next = current ? `${current} ${word}` : word;
      if (current && width(next, font, size) > max) {
        lines.push(current);
        current = word;
      } else current = next;
    }
    if (current) lines.push(current);
    return lines;
  };

  // ── سربرگ ───────────────────────────────────────────────
  doc.rect(0, 0, PAGE.width, 74).fill(BRAND_COLOR);
  line(BRAND, right, 18, 'bold', 22, '#ffffff');
  line(voucher.title, right, 48, 'regular', 11, '#ffffff');
  const issued = `تاریخ صدور: ${voucher.issuedAt}`;
  line(issued, left + width(issued, 'regular', 9), 50, 'regular', 9, '#ffffff');

  // ── شمارهٔ پیگیری ───────────────────────────────────────
  let y = 92;
  doc
    .roundedRect(left, y, right - left, 46, 8)
    .lineWidth(1)
    .stroke(LINE);
  line(voucher.trackingLabel ?? 'شمارهٔ پیگیری', right - 12, y + 15, 'regular', 10, MUTED);
  const tracking = voucher.trackingNo;
  line(tracking, left + 12 + width(tracking, 'bold', 18), y + 9, 'bold', 18);
  y += 62;

  // ── موضوع (هتل / مسیر) ───────────────────────────────────
  for (const subjectLine of wrap(voucher.subject, right - left, 'bold', 14)) {
    line(subjectLine, right, y, 'bold', 14);
    y += 22;
  }
  y += 4;

  // ── ردیف‌ها ──────────────────────────────────────────────
  const labelWidth = 92;
  const valueEdge = right - labelWidth;
  const valueMax = valueEdge - left;
  for (const row of voucher.rows) {
    if (!row.value) continue;
    line(row.label, right, y, 'regular', 10, MUTED);
    const valueLines = wrap(row.value, valueMax, 'regular', 10.5);
    for (const valueLine of valueLines) {
      line(valueLine, valueEdge, y, 'regular', 10.5);
      y += 17;
    }
    y += 3;
    doc
      .moveTo(left, y - 4)
      .lineTo(right, y - 4)
      .lineWidth(0.5)
      .stroke(LINE);
  }

  // ── جدول (مسافران/بلیت‌ها) ───────────────────────────────
  if (voucher.table && voucher.table.rows.length) {
    y += 6;
    line(voucher.table.title, right, y, 'bold', 11);
    y += 20;
    const columns = voucher.table.columns.length;
    const columnWidth = (right - left) / columns;
    voucher.table.columns.forEach((column, index) =>
      line(column, right - index * columnWidth, y, 'regular', 9, MUTED),
    );
    y += 15;
    for (const row of voucher.table.rows) {
      row.forEach((cell, index) =>
        line(cell, right - index * columnWidth, y, 'regular', 10),
      );
      y += 17;
      if (y > PAGE.height - 120) {
        doc.addPage({ size: [PAGE.width, PAGE.height], margin: PAGE.margin });
        y = PAGE.margin;
      }
    }
  }

  // ── مبلغ ────────────────────────────────────────────────
  y += 8;
  doc.roundedRect(left, y, right - left, 40, 8).fill('#f3f4f6');
  line('مبلغ کل', right - 12, y + 13, 'regular', 10, MUTED);
  line(
    voucher.amount,
    left + 12 + width(voucher.amount, 'bold', 14),
    y + 10,
    'bold',
    14,
  );
  y += 54;

  // ── پانویس ──────────────────────────────────────────────
  if (voucher.note) {
    for (const noteLine of wrap(voucher.note, right - left, 'regular', 9)) {
      line(noteLine, right, y, 'regular', 9, MUTED);
      y += 15;
    }
  }
  const footerY = PAGE.height - PAGE.margin - 14;
  doc
    .moveTo(left, footerY - 8)
    .lineTo(right, footerY - 8)
    .lineWidth(0.5)
    .stroke(LINE);
  line(
    `پشتیبانی ${BRAND}: ${supportPhone()}`,
    right,
    footerY,
    'regular',
    9,
    MUTED,
  );

  doc.end();
  return done.then((pdf) => ({ pdf, text: drawn }));
}

function sanitize(voucher: VoucherDocument): VoucherDocument {
  const clean = stripSupplierNames;
  return {
    ...voucher,
    title: clean(voucher.title),
    trackingNo: clean(voucher.trackingNo),
    subject: clean(voucher.subject),
    rows: voucher.rows.map((row) => ({
      label: clean(row.label),
      value: clean(row.value),
    })),
    table: voucher.table && {
      title: clean(voucher.table.title),
      columns: voucher.table.columns.map(clean),
      rows: voucher.table.rows.map((row) => row.map(clean)),
    },
    amount: clean(voucher.amount),
    note: voucher.note && clean(voucher.note),
  };
}
