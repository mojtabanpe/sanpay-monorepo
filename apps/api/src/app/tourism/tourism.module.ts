import { FlightsController } from './flights/flights.controller';
import { FlightProvider } from './flights/flight-provider';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { GdsWebhookGuard } from './gds-webhook.guard';
import { HotelProvidersModule } from './hotel-providers.module';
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
  imports: [AuthModule, UpgModule, HotelProvidersModule],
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
    JwtAuthGuard,
    GdsWebhookGuard,
    FlightsService,
    FlightProvider,
    HotelBookingFulfiller,
    FlightBookingFulfiller,
    VoucherService,
  ],
})
export class TourismModule {}
