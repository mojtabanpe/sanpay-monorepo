import { APP_INTERCEPTOR } from '@nestjs/core';
import { AdminAuditInterceptor, AdminAuditController } from './admin-audit';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AvatarsModule } from '../avatars/avatars.module';
import { HotelProvidersModule } from '../tourism/hotel-providers.module';
import { AdminAuthService } from './admin-auth.service';
import { AdminCompaniesService } from './admin-companies.service';
import { AdminSiteCostsService } from './admin-site-costs.service';
import { AdminEmployeesService } from './admin-employees.service';
import { AdminJwtGuard } from './admin-jwt.guard';
import { AdminReportsService } from './admin-reports.service';
import { AdminTourismSplitService } from './admin-tourism-split.service';
import { AdminStoresService } from './admin-stores.service';
import { AdminWalletsService } from './admin-wallets.service';
import {
  AdminAllocationsController,
  AdminAuthController,
  AdminCompaniesController,
  AdminEmployeesController,
  AdminHotelProvidersController,
  AdminReportsController,
  AdminSettingsController,
  AdminSiteCostsController,
  AdminStoresController,
  AdminUsersController,
  AdminWalletsController,
} from './admin.controller';

/**
 * داشبورد مدیریت (`apps/dashboard`). JwtModule سراسری در AuthModule ثبت شده،
 * پس اینجا فقط سرویس‌ها و کنترلرها می‌آیند.
 */
@Module({
  imports: [AuthModule, AvatarsModule, HotelProvidersModule],
  controllers: [
    AdminAuditController,
    AdminAuthController,
    AdminSettingsController,
    AdminUsersController,
    AdminCompaniesController,
    AdminEmployeesController,
    AdminAllocationsController,
    AdminStoresController,
    AdminWalletsController,
    AdminReportsController,
    AdminSiteCostsController,
    AdminHotelProvidersController,
  ],
  providers: [
    { provide: APP_INTERCEPTOR, useClass: AdminAuditInterceptor },
    AdminAuthService,
    AdminSiteCostsService,
    AdminCompaniesService,
    AdminEmployeesService,
    AdminStoresService,
    AdminWalletsService,
    AdminReportsService,
    AdminTourismSplitService,
    AdminJwtGuard,
  ],
})
export class AdminModule {}
