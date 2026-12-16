import { FlightsController } from './flights/flights.controller';
import { FlightProvider } from './flights/flight-provider';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { GdsWebhookGuard } from './gds-webhook.guard';
import { Eghamat24Provider } from './providers/eghamat24/eghamat24.provider';
import { GrsHttpClient } from './providers/eghamat24/grs-http.client';
import { GrsMockClient } from './providers/eghamat24/grs-mock.client';
import { GrsClient } from './providers/eghamat24/grs.types';
import { HotelProviderRouter } from './providers/hotel-provider.router';
import { GdsHttpClient } from './providers/hotelyar/gds-http.client';
import { GdsMockClient } from './providers/hotelyar/gds-mock.client';
import { GdsClient } from './providers/hotelyar/gds.types';
import { HotelyarProvider } from './providers/hotelyar/hotelyar.provider';
import { TourismWebhookController } from './tourism-webhook.controller';
import { TourismWebhookService } from './tourism-webhook.service';
import { HotelyarStatusSync } from './hotelyar-status-sync.service';
import {
  HotelyarRecoveryController,
  HotelyarRecoveryService,
} from './hotelyar-recovery.controller';
import { HotelRefundController } from './hotel-refund.controller';
import { HotelRefundService } from './hotel-refund.service';
import { AdminJwtGuard } from '../admin/admin-jwt.guard';
import { TourismController } from './tourism.controller';
import { TourismService } from './tourism.service';
import { TravelersService } from './travelers.service';
import { FlightsService } from './flights/flights.service';
import { FlightBookingFulfiller } from './flights/flight-booking.fulfiller';
import { HotelBookingFulfiller } from './hotel-booking.fulfiller';
import { UpgModule } from '../upg/upg.module';
import { VoucherService } from './voucher/voucher.service';
import { HotelCancelService } from './hotel-cancel.service';
import { HotelCancelAdminController } from './hotel-cancel.controller';

@Module({
  imports: [AuthModule, UpgModule],
  controllers: [
    TourismController,
    TourismWebhookController,
    FlightsController,
    HotelyarRecoveryController,
    HotelRefundController,
    HotelCancelAdminController,
  ],
  providers: [
    TourismService,
    TravelersService,
    HotelCancelService,
    TourismWebhookService,
    HotelyarStatusSync,
    HotelyarRecoveryService,
    HotelRefundService,
    AdminJwtGuard,
    HotelProviderRouter,
    HotelyarProvider,
    Eghamat24Provider,
    JwtAuthGuard,
    GdsWebhookGuard,
    {
      // `GDS_MODE=live` به API واقعی هتل‌یار وصل می‌شود؛ هر مقدار دیگری (و
      // نبودِ متغیر) عمداً ماک است تا یک .env ناقص به‌جای خطای واضح، نیمه‌کاره
      // به سرور واقعی وصل نشود.
      provide: GdsClient,
      useClass: process.env.GDS_MODE === 'live' ? GdsHttpClient : GdsMockClient,
    },
    {
      provide: GrsClient,
      useClass: process.env.GRS_MODE === 'live' ? GrsHttpClient : GrsMockClient,
    },
    FlightsService,
    FlightProvider,
    HotelBookingFulfiller,
    FlightBookingFulfiller,
    VoucherService,
  ],
})
export class TourismModule {}
