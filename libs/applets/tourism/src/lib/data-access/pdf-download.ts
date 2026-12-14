/** فایل PDF دریافتی (Blob) را با نام مشخص در مرورگر دانلود می‌کند */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Safari دانلود را بعد از click شروع می‌کند؛ آزادسازی فوری لینک را باطل می‌کند
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
