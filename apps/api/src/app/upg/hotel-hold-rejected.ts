import { BadRequestException } from '@nestjs/common';

/** UPG notifies only after the wallet refund succeeds. */
export class HotelHoldRejected extends BadRequestException {
  constructor(readonly hotelName: string, readonly referenceNo: string) {
    super('رزرو نزد هتل نهایی نشد؛ مبلغ برگشت داده شد');
  }
}
