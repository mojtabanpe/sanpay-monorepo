import { Module } from '@nestjs/common';
import { Eghamat24Provider } from './providers/eghamat24/eghamat24.provider';
import { GrsHttpClient } from './providers/eghamat24/grs-http.client';
import { GrsMockClient } from './providers/eghamat24/grs-mock.client';
import { GrsClient } from './providers/eghamat24/grs.types';
import { HotelProviderRouter } from './providers/hotel-provider.router';
import { GdsHttpClient } from './providers/hotelyar/gds-http.client';
import { GdsMockClient } from './providers/hotelyar/gds-mock.client';
import { GdsClient } from './providers/hotelyar/gds.types';
import { HotelyarProvider } from './providers/hotelyar/hotelyar.provider';
import { HotelProviderSettingsService } from './hotel-provider-settings.service';

/**
 * Hotel provider stack (providers + router + admin-controlled settings).
 *
 * Imported by TourismModule (serving employee requests) and by AdminModule
 * (the /api/admin/tourism/hotel-providers endpoint). PrismaModule is global.
 */
@Module({
  providers: [
    HotelProviderSettingsService,
    HotelProviderRouter,
    HotelyarProvider,
    Eghamat24Provider,
    {
      // `GDS_MODE=live` connects to the real hotelyar API; any other value
      // (or a missing var) deliberately uses the mock so a partial .env never
      // half-connects to the real server.
      provide: GdsClient,
      useClass: process.env.GDS_MODE === 'live' ? GdsHttpClient : GdsMockClient,
    },
    {
      provide: GrsClient,
      useClass: process.env.GRS_MODE === 'live' ? GrsHttpClient : GrsMockClient,
    },
  ],
  exports: [
    HotelProviderSettingsService,
    HotelProviderRouter,
    HotelyarProvider,
    Eghamat24Provider,
    GdsClient,
    GrsClient,
  ],
})
export class HotelProvidersModule {}
