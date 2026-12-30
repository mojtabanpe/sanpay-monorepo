import { Route } from '@angular/router';
import {
  adminGuard,
  adminPermissionGuard,
  superAdminGuard,
} from './core/auth.guard';

/**
 * ورود بیرون از پوسته است؛ بقیهٔ صفحات داخل `Shell` (نوار کناری + محتوای تمام‌عرض)
 * و پشت `adminGuard` قرار می‌گیرند.
 */
export const appRoutes: Route[] = [
  {
    path: 'login',
    loadComponent: () => import('./pages/login/login').then((m) => m.LoginPage),
  },
  {
    path: '',
    loadComponent: () => import('./layout/shell').then((m) => m.Shell),
    canActivate: [adminGuard],
    canActivateChild: [adminPermissionGuard],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'overview' },
      {
        path: 'overview',
        data: { adminResource: 'overview' },
        loadComponent: () =>
          import('./pages/overview/overview').then((m) => m.OverviewPage),
      },
      {
        path: 'companies',
        data: { adminResource: 'companies' },
        loadComponent: () =>
          import('./pages/companies/companies').then((m) => m.CompaniesPage),
      },
      {
        path: 'employees',
        data: { adminResource: 'employees' },
        loadComponent: () =>
          import('./pages/employees/employees').then((m) => m.EmployeesPage),
      },
      {
        path: 'employees/:id',
        data: { adminResource: 'employees' },
        loadComponent: () =>
          import('./pages/employee-detail/employee-detail').then(
            (m) => m.EmployeeDetailPage,
          ),
      },
      {
        path: 'wallets',
        data: { adminResource: 'wallets' },
        loadComponent: () =>
          import('./pages/wallets/wallets').then((m) => m.WalletsPage),
      },
      {
        path: 'stores',
        data: { adminResource: 'stores' },
        loadComponent: () =>
          import('./pages/stores/stores').then((m) => m.StoresPage),
      },
      {
        path: 'payments',
        data: { adminResource: 'payments' },
        loadComponent: () =>
          import('./pages/payments/payments').then((m) => m.PaymentsPage),
      },
      {
        path: 'gateway-payments',
        data: { adminResource: 'gateway-payments' },
        loadComponent: () =>
          import('./pages/gateway-payments/gateway-payments').then(
            (m) => m.GatewayPaymentsPage,
          ),
      },
      {
        path: 'gateway-payments/:id',
        data: { adminResource: 'gateway-payments' },
        loadComponent: () =>
          import('./pages/gateway-payment/gateway-payment').then(
            (m) => m.GatewayPaymentPage,
          ),
      },
      {
        path: 'card-payouts',
        data: { adminResource: 'card-payouts' },
        loadComponent: () =>
          import('./pages/card-payouts/card-payouts').then(
            (m) => m.CardPayoutsPage,
          ),
      },
      {
        path: 'upg-review',
        data: { adminResource: 'upg-review' },
        loadComponent: () =>
          import('./pages/upg-review/upg-review').then((m) => m.UpgReviewPage),
      },
      {
        path: 'gateways',
        data: { adminResource: 'gateways' },
        loadComponent: () =>
          import('./pages/gateways/gateways').then((m) => m.GatewaysPage),
      },
      {
        path: 'settlements',
        data: { adminResource: 'settlements' },
        loadComponent: () =>
          import('./pages/settlements/settlements').then((m) => m.Settlements),
      },
      {
        path: 'bookings',
        data: { adminResource: 'bookings' },
        loadComponent: () =>
          import('./pages/bookings/bookings').then((m) => m.BookingsPage),
      },
      {
        path: 'hotel-cancel-requests',
        data: { adminResource: 'hotel-cancel-requests' },
        loadComponent: () =>
          import('./pages/hotel-cancel-requests/hotel-cancel-requests').then(
            (m) => m.HotelCancelRequestsPage,
          ),
      },
      {
        path: 'flight-bookings',
        data: { adminResource: 'flight-bookings' },
        loadComponent: () =>
          import('./pages/flight-bookings/flight-bookings').then(
            (m) => m.FlightBookings,
          ),
      },
      {
        path: 'tourism-split',
        data: { adminResource: 'tourism-split' },
        loadComponent: () =>
          import('./pages/tourism-split/tourism-split').then(
            (m) => m.TourismSplit,
          ),
      },
      {
        path: 'audit-logs',
        canActivate: [superAdminGuard],
        loadComponent: () =>
          import('./pages/audit/audit').then((m) => m.AuditPage),
      },
      {
        path: 'admins',
        canActivate: [superAdminGuard],
        loadComponent: () =>
          import('./pages/admins/admins').then((m) => m.AdminsPage),
      },
      {
        path: 'site-costs',
        canActivate: [superAdminGuard],
        loadComponent: () =>
          import('./pages/site-costs/site-costs').then(
            (m) => m.SiteCostsPage,
          ),
      },
      {
        path: 'settings',
        loadComponent: () =>
          import('./pages/settings/settings').then((m) => m.SettingsPage),
      },
    ],
  },
  { path: '**', redirectTo: '' },
];
