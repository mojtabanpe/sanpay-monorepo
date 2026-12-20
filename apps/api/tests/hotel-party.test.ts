import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { hotelPassengers, checkParty } from '../src/app/tourism/hotel-party';
import { CreateBookingDto } from '../src/app/tourism/dto/tourism.dto';
import { Eghamat24Provider } from '../src/app/tourism/providers/eghamat24/eghamat24.provider';
import { HotelyarProvider } from '../src/app/tourism/providers/hotelyar/hotelyar.provider';
import { TourismService } from '../src/app/tourism/tourism.service';
const identity = {
  firstName: 'علی',
  lastName: 'تستی',
  mobile: '09120000000',
  nationalCode: '1234567890',
};
const dto = {
  hotelId: 'eg:3',
  roomId: 'eg:3:4:5',
  checkin: '2030-01-01',
  nights: 1,
  expectedAmount: 1000,
  capacity: 4,
  childAges: [7, 0],
  guest: { ...identity, birthdate: '2000-01-02' },
  companions: [20, 7, 0].map((age, i) => ({
    ...identity,
    age,
    nationalCode: String(2000000000 + i),
  })),
};
test('hotel validates dates, identities, ages and capacity', () => {
  assert.deepEqual(validateSync(plainToInstance(CreateBookingDto, dto)), []);
  assert.deepEqual(
    hotelPassengers(dto, 'hy').map((g) => g.age),
    [29, 20, 7, 0],
  );
  for (const x of [
    { capacity: 3 },
    { childAges: [7] },
    { guest: { ...dto.guest, birthdate: '2020-01-01' } },
    { guest: { ...dto.guest, birthdate: '2000-02-31' } },
    {
      companions: [
        dto.companions[0],
        dto.companions[1],
        { ...dto.companions[2], nationalCode: identity.nationalCode },
      ],
    },
  ])
    assert.throws(() => hotelPassengers({ ...dto, ...x }, 'eg'));
  for (const ages of [[0, 0], [12], [-1], [1.5]])
    assert.throws(() => checkParty(2, ages));
  assert.throws(() => checkParty(11));
  assert.ok(
    validateSync(
      plainToInstance(CreateBookingDto, {
        ...dto,
        companions: [{ ...dto.companions[0], age: -1 }],
      }),
    ).length,
  );
});
test('one room, full guest list, passport and ages in reservation', async () => {
  const input = {
    ...dto,
    guest: { ...dto.guest, nationalCode: '', passportNumber: 'aa12345' },
  };
  assert.throws(() => hotelPassengers(input, 'hy'));
  let called = false;
  const provider = new Eghamat24Provider({
    reserve: async ({ rooms: [r] }) => {
      called = true;
      assert.equal(r.count, 1);
      assert.equal(r.adult_count, 2);
      assert.deepEqual(r.children, [7, 0]);
      assert.equal(r.guests.length, 4);
      assert.equal(r.guests[0].passport_number, 'AA12345');
      assert.equal(r.guests[1].national_code, '2000000000');
      return {
        status: 'booked',
        confirmation_code: '123',
        total_sales_price: 1000,
      };
    },
  } as never);
  await provider.reserve({
    ...input,
    referenceNo: '100',
    passengers: hotelPassengers(input, 'eg'),
  });
  assert.ok(called);
});
test('one room, no extra beds and no sensitive IDs in description', async () => {
  const provider = new HotelyarProvider({
    book: async ({ passenger }) => {
      assert.equal(passenger.length, 1);
      assert.deepEqual(passenger[0].extraPerson, []);
      assert.match(passenger[0].description, /علی تستی \(7 سال\)/);
      assert.doesNotMatch(passenger[0].description, /\d{10}/);
      return { statusCode: '0' };
    },
  } as never);
  await provider.reserve({
    ...dto,
    hotelId: 'hy:1',
    roomId: 'hy:2',
    referenceNo: '100',
    passengers: hotelPassengers(dto, 'hy'),
  });
});
test('refuse insufficient capacity and changed price before charging', async () => {
  const service = Object.assign(Object.create(TourismService.prototype), {
    prisma: { employee: { findUnique: async () => ({}) } },
    search: async (params) => {
      assert.equal(params.capacity, 4);
      assert.deepEqual(params.childAges, [7, 0]);
      return [
        {
          rooms: [
            { roomId: dto.roomId, price: 2000, freeCapacity: 1, capacity: 3 },
          ],
        },
      ];
    },
  });
  await assert.rejects(service.book('1', dto), /موجود نیست/);
  service.quote = async () => ({ amount: 2000 });
  await assert.rejects(service.book('1', dto), /قیمت تغییر/);
});
