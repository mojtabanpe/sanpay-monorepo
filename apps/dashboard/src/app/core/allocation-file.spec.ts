import { parseAllocationFile } from './allocation-file';

describe('parseAllocationFile', () => {
  it('parses a three-column CSV with Persian headers', async () => {
    const result = await parseCsv(
      'کد ملی,مبلغ شارژ (ریال),تاریخ انقضا\n' +
        '0012345678,"10,000,000",۱۴۰۵/۰۶/۳۱\n' +
        '0098765432,8000000,۱۴۰۵/۰۶/۳۱',
    );

    expect(result.errors).toEqual([]);
    expect(result.entries).toEqual([
      { nationalCode: '0012345678', cap: 10_000_000, expiresAt: '2026-09-22' },
      { nationalCode: '0098765432', cap: 8_000_000, expiresAt: '2026-09-22' },
    ]);
  });

  it('accepts any positive rial amount and rejects zero', async () => {
    const result = await parseCsv(
      'کد ملی,مبلغ شارژ (ریال),تاریخ انقضا\n' +
        '0012345678,500,۱۴۰۵/۰۶/۳۱\n' +
        '0098765432,0,۱۴۰۵/۰۶/۳۱\n' +
        '0011223344,15,۱۴۰۵/۰۶/۳۱',
    );
    expect(result.entries.map((entry) => entry.cap)).toEqual([500, 15]);
    expect(result.errors).toHaveLength(1);
  });

  it('reads the default column order without headers', async () => {
    const result = await parseCsv(
      '0012345678,6000000,1405-06-31\n0098765432,4000000,1405-06-31',
    );

    expect(result.errors).toEqual([]);
    expect(result.entries.map((entry) => entry.cap)).toEqual([
      6_000_000, 4_000_000,
    ]);
  });

  it('ignores the rank column of an old file that has headers', async () => {
    const result = await parseCsv(
      'کد ملی,رده سازمانی,سقف اعتبار,تاریخ انقضا\n' +
        '0012345678,مدیر,6000000,۱۴۰۵/۰۶/۳۱',
    );

    expect(result.errors).toEqual([]);
    expect(result.entries).toEqual([
      { nationalCode: '0012345678', cap: 6_000_000, expiresAt: '2026-09-22' },
    ]);
  });

  it('rejects an old four-column file without headers instead of misreading it', async () => {
    const result = await parseCsv('0012345678,مدیر,6000000,1405/06/31');

    expect(result.entries).toEqual([]);
    expect(result.errors[0]).toContain('سه ستون');
  });

  it('tolerates empty trailing cells in a header-less file', async () => {
    const result = await parseCsv('0012345678,6000000,1405/06/31,,');

    expect(result.errors).toEqual([]);
    expect(result.entries).toHaveLength(1);
  });

  it('rejects a header-based file when the amount column is missing', async () => {
    const result = await parseCsv('کد ملی,تاریخ انقضا\n0012345678,۱۴۰۵/۰۶/۳۱');

    expect(result.entries).toEqual([]);
    expect(result.errors[0]).toContain('مبلغ شارژ');
  });

  it('parses an XLSX workbook with Persian headers and numeric cells', async () => {
    const result = await parseAllocationFile(
      xlsxFile('allocations.xlsx', SAMPLE_ALLOCATION_XLSX_BASE64),
    );

    expect(result.errors).toEqual([]);
    expect(result.entries).toEqual([
      { nationalCode: '0012345678', cap: 10_000_000, expiresAt: '2026-09-22' },
      { nationalCode: '3070650503', cap: 86_134_035, expiresAt: '2027-03-20' },
    ]);
  });
});

function parseCsv(content: string) {
  return parseAllocationFile({
    name: 'allocations.csv',
    text: async () => content,
  } as File);
}

function xlsxFile(name: string, base64: string): File {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const file = new File([bytes], name, {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  });
  return file;
}

const SAMPLE_ALLOCATION_XLSX_BASE64 =
  'UEsDBBQAAAAIALC9fF29XP2Q8gAAABwCAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbK2RvU7DMBDHX8XyWsVOOyCEknQodASG8gCHc0ms+Es+t4S3x0kLAyqwMJ3s/8fvZFfbyRp2wkjau5qvRckZOuVb7fqavxz2xS3fNtXhPSCxbHVU8yGlcCclqQEtkPABXVY6Hy2kfIy9DKBG6FFuyvJGKu8SulSkuYM31T12cDSJPUz5+oyNaIiz3dk4s2oOIRitIGVdnlz7jVJcCCInFw8NOtAqG7i8SpiVnwGX3FN+h6hbZM8Q0yPY7JKTkW8+jq/ej+L3kitb+q7TCluvjjZHBIWI0NKAmKwRyxQWtFv9zV/MJJex/udFvvo/95DLdzcfUEsDBBQAAAAIALC9fF0cSfe+pAAAABYBAAALAAAAX3JlbHMvLnJlbHONz8EOwiAMBuBXIb07pgdjzNguxmRXMx8AWcfIBiWAOt9ejs548Nj0/7+mVbPYmT0wRENOwLYogaFT1BunBVy78+YATV1dcJYpJ+JofGS54qKAMSV/5DyqEa2MBXl0eTNQsDLlMWjupZqkRr4ryz0PnwasTdb2AkLbb4F1L4//2DQMRuGJ1N2iSz9OfCWyLIPGJGCZ+ZPCdCOaiowCryu+erB+A1BLAwQUAAAACACwvXxdHTwHyK4AAAAKAQAADwAAAHhsL3dvcmtib29rLnhtbI2Pyw6CQAxFf2XSvQ64MIbw2BgT1+oHjFBgAjMl7fj4fEeQvavevk578+rtRvVEFku+gHSbgEJfU2N9V8DtetocoCrzF/FwJxpUnPZSQB/ClGktdY/OyJYm9LHTEjsTYsqdlonRNNIjBjfqXZLstTPWw0LI+B8Gta2t8Uj1w6EPC4RxNCH+Kr2dBMp8viC/qLxxWMDlq1NQc+3cRFugOLNR8LlJQZe5Xtf06qz8AFBLAwQUAAAACACwvXxd8KZigaYAAAAXAQAAGgAAAHhsL19yZWxzL3dvcmtib29rLnhtbC5yZWxzjc9LCsIwEADQq4TZ22ldiEjTbkToVuoBQjpNSpsPSfzd3uBCLLhwNczvDVO3D7OwG4U4OcuhKkpgZKUbJqs4XPrTZg9tU59pESlPRD35yPKKjRx0Sv6AGKUmI2LhPNncGV0wIuU0KPRCzkIRbstyh+HbgLXJuoFD6IYKWP/09I/txnGSdHTyasimHyfw7sIcNVHKqAiKEodPKeI7VEVWAZsaVx82L1BLAwQUAAAACACwvXxdP7oqkEEBAACEAgAAGAAAAHhsL3dvcmtzaGVldHMvc2hlZXQxLnhtbH1SQU4CMRS9StOVLuS3U2ZE0ykRjRdQDzAZKkxkOqTTgGsDrjiAN0BdaEiMC0/SgcvYATMBw9DV7/t977/Xlrcf0wEaSZ0nmQoxbRCMpIqzbqJ6Ib67vT5p4bbg40w/5H0pDXLHVR7ivjHDc4A87ss0yhvZUCrXuc90Ghm31T3Ih1pG3TUpHYBHSABplCgs+Bq7ikwkuM7GSLuxDo3L4oJiZEKcqEGi5I3RDk9ywY1YvtlPVEyLyWrGwQgOJQzxH61TRyum9rWY2B9kv+zcLpYv6MguVjM7LybHe3Qu63Tse0l3xA/kuM/Fk/22810BcFmqQF4VyKtRJIR6rOkHp619eUr+SFCyWRxG2ybrJGmT+OCumdEDzljljK1nMHJKAp/4hO1O6WzarYCyJmH+PwvskAXqgXe2zwJsvTxUX0r8AlBLAQIUAxQAAAAIALC9fF29XP2Q8gAAABwCAAATAAAAAAAAAAAAAACAAQAAAABbQ29udGVudF9UeXBlc10ueG1sUEsBAhQDFAAAAAgAsL18XRxJ976kAAAAFgEAAAsAAAAAAAAAAAAAAIABIwEAAF9yZWxzLy5yZWxzUEsBAhQDFAAAAAgAsL18XR08B8iuAAAACgEAAA8AAAAAAAAAAAAAAIAB8AEAAHhsL3dvcmtib29rLnhtbFBLAQIUAxQAAAAIALC9fF3wpmKBpgAAABcBAAAaAAAAAAAAAAAAAACAAcsCAAB4bC9fcmVscy93b3JrYm9vay54bWwucmVsc1BLAQIUAxQAAAAIALC9fF0/uiqQQQEAAIQCAAAYAAAAAAAAAAAAAACAAakDAAB4bC93b3Jrc2hlZXRzL3NoZWV0MS54bWxQSwUGAAAAAAUABQBFAQAAIAUAAAAA';
