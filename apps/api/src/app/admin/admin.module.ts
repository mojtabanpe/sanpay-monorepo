import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AvatarsModule } from '../avatars/avatars.module';
import { AdminAuthService } from './admin-auth.service';
import { AdminCompaniesService } from './admin-companies.service';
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
  AdminReportsController,
  AdminSettingsController,
  AdminStoresController,
  AdminUsersController,
  AdminWalletsController,
} from './admin.controller';

/**
 * داشبورد مدیریت (`apps/dashboard`). JwtModule سراسری در AuthModule ثبت شده،
 * پس اینجا فقط سرویس‌ها و کنترلرها می‌آیند.
 */
@Module({
  imports: [AuthModule, AvatarsModule],
  controllers: [
    AdminAuthController,
    AdminSettingsController,
    AdminUsersController,
    AdminCompaniesController,
    AdminEmployeesController,
    AdminAllocationsController,
    AdminStoresController,
    AdminWalletsController,
    AdminReportsController,
  ],
  providers: [
    AdminAuthService,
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
