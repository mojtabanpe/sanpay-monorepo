import {
  employeeTemplateCsv,
  parseBirthDate,
  parseEmployeeFile,
} from './employee-file';

describe('parseEmployeeFile', () => {
  it.each(['همسر کارپذیر', 'همسرکارپذیر', 'همسر كارپذير', 'EMPLOYEE_SPOUSE'])(
    'accepts the employee spouse rank: %s',
    async (rank) => {
      const result = await parse(
        'کد ملی,نام,نام خانوادگی,موبایل,سمت\n' +
          `0012345678,علی,رضایی,09123456789,${rank}`,
      );
      expect(result.errors).toEqual([]);
      expect(result.entries[0].organizationalRank).toBe('EMPLOYEE_SPOUSE');
    },
  );

  it.each(['مدیرعامل', 'مدیر عامل', 'مدیر‌عامل', 'CEO'])(
    'accepts the CEO rank: %s',
    async (rank) => {
      const result = await parse('کد ملی,نام,نام خانوادگی,موبایل,رده سازمانی\n' +
        `0012345678,علی,رضایی,09123456789,${rank}`);
      expect(result.errors).toEqual([]);
      expect(result.entries[0].organizationalRank).toBe('CEO');
    },
  );

  it('imports the downloadable template without a personnel code', async () => {
    const result = await parse(employeeTemplateCsv());
    expect(result.errors).toEqual([]);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].birthDate).toBe('1991-10-07');
    expect(result.entries[0].personnelCode).toBeUndefined();
  });

  it('rejects invalid, incomplete and future Persian birthdays', () => {
    expect(() => parseBirthDate('1404', '7', '31')).toThrow();
    expect(() => parseBirthDate('1370', '', '15')).toThrow();
    expect(() => parseBirthDate('1500', '1', '1')).toThrow();
    expect(parseBirthDate('۱۳۷۰', '۷', '۱۵')).toBe('1991-10-07');
    expect(parseBirthDate('', '', '')).toBeUndefined();
  });

  it('parses employees with Persian digits and ranks', async () => {
    const result = await parse(
      'کد ملی,کد پرسنلی,نام,نام خانوادگی,موبایل,رده سازمانی\n' +
        '۰۰۱۲۳۴۵۶۷۸,۱۲۳,علی,رضایی,۰۹۱۲۳۴۵۶۷۸۹,مدیر',
    );
    expect(result.errors).toEqual([]);
    expect(result.entries[0]).toMatchObject({
      rowNumber: 2,
      nationalCode: '0012345678',
      phone: '09123456789',
      organizationalRank: 'MANAGER',
    });
  });

  it('reports invalid phone and rank rows', async () => {
    const result = await parse(
      'کد ملی,کد پرسنلی,نام,نام خانوادگی,موبایل,رده سازمانی\n' +
        '0012345678,123,علی,رضایی,02112345678,سرپرست',
    );
    expect(result.entries).toEqual([]);
    expect(result.errors[0]).toContain('موبایل');
  });

  it('parses an XLSX workbook with Persian headers', async () => {
    const result = await parseEmployeeFile(
      xlsxFile('employees.xlsx', SAMPLE_EMPLOYEE_XLSX_BASE64),
    );
    expect(result.errors).toEqual([]);
    expect(result.entries).toEqual([
      {
        rowNumber: 2,
        nationalCode: '0012345678',
        birthDate: undefined,
        firstName: 'علی',
        lastName: 'رضایی',
        phone: '09123456789',
        organizationalRank: 'EMPLOYEE',
      },
    ]);
  });
});

function parse(content: string) {
  return parseEmployeeFile({
    name: 'employees.csv',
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

const SAMPLE_EMPLOYEE_XLSX_BASE64 =
  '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';
