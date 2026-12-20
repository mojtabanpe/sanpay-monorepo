import { BadRequestException } from '@nestjs/common';
import type { CreateBookingDto } from './dto/tourism.dto';

export function checkParty(capacity: number, ages: number[] = []) {
  if (
    !Number.isInteger(capacity) ||
    capacity < 1 ||
    capacity > 10 ||
    ages.length >= capacity ||
    ages.some((a) => !Number.isInteger(a) || a < 0 || a > 11)
  )
    throw new BadRequestException('تعداد مسافران یا سن کودکان معتبر نیست');
}

export function hotelPassengers(dto: CreateBookingDto, provider: string) {
  const { guest, checkin } = dto;
  const birth = new Date(guest.birthdate);
  const age =
    Number(checkin.slice(0, 4)) -
    Number(guest.birthdate.slice(0, 4)) -
    Number(checkin.slice(5) < guest.birthdate.slice(5));
  if (
    !Number.isFinite(birth.valueOf()) ||
    birth.toISOString().slice(0, 10) !== guest.birthdate ||
    !Number.isInteger(age) ||
    age < 12 ||
    age > 120
  )
    throw new BadRequestException(
      'سن مسافر اصلی در روز ورود باید حداقل ۱۲ سال باشد',
    );
  const list = [{ ...guest, age }, ...(dto.companions ?? [])].map((g) => ({
    firstName: g.firstName.trim(),
    lastName: g.lastName.trim(),
    age: g.age,
    mobile: g.mobile,
    nationalCode: g.nationalCode,
    passportNumber: g.passportNumber?.toUpperCase() ?? '',
  }));
  const ages = list.filter((g) => g.age < 12).map((g) => g.age);
  checkParty(dto.capacity ?? 1, dto.childAges ?? []);
  if (
    list.length !== (dto.capacity ?? 1) ||
    ages.join(',') !== (dto.childAges ?? []).join(',')
  )
    throw new BadRequestException('مشخصات مسافران با جستجو مطابقت ندارد');
  const ids = new Set<string>();
  for (const g of list) {
    if (!g.firstName || !g.lastName || !!g.nationalCode === !!g.passportNumber)
      throw new BadRequestException(
        'برای هر مسافر نام و یک مدرک شناسایی وارد کنید',
      );
    if (provider === 'hy' && g.passportNumber)
      throw new BadRequestException('برای این اتاق کد ملی لازم است');
    const id = g.nationalCode || g.passportNumber;
    if (ids.has(id)) throw new BadRequestException('مدرک شناسایی تکراری است');
    ids.add(id);
  }
  return list;
}
