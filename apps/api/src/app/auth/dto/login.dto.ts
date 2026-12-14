import { Transform } from 'class-transformer';
import { IsString, Length, Matches, MinLength } from 'class-validator';

/** ارقام فارسی/عربی → انگلیسی و حذف فاصله؛ تا تطبیق با رکورد ثبت‌شده به نوع کیبورد وابسته نباشد */
export function toAsciiDigits(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  return value
    .trim()
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

const AsciiDigits = () => Transform(({ value }) => toAsciiDigits(value));

export class LoginDto {
  @IsString()
  @Matches(/^09\d{9}$/, { message: 'شماره موبایل معتبر نیست' })
  phone!: string;

  @IsString()
  @Length(6, 72, { message: 'رمز عبور باید حداقل ۶ کاراکتر باشد' })
  password!: string;
}

export class RequestOtpDto {
  @AsciiDigits()
  @IsString()
  @Matches(/^\d{10}$/, { message: 'کد ملی باید ۱۰ رقم باشد' })
  nationalCode!: string;

  @AsciiDigits()
  @IsString()
  @Matches(/^09\d{9}$/, { message: 'شماره موبایل معتبر نیست' })
  phone!: string;
}

export class VerifyOtpDto extends RequestOtpDto {
  @AsciiDigits()
  @IsString()
  @Matches(/^\d{6}$/, { message: 'کد یک‌بارمصرف باید ۶ رقم باشد' })
  code!: string;
}

export class SetInitialPasswordDto {
  @IsString()
  @MinLength(8, { message: 'رمز عبور باید حداقل ۸ کاراکتر باشد' })
  password!: string;
}
