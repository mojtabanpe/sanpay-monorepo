import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { AuditPage } from './audit';

it('renders Persian audit details and keeps applied filters across pages', async () => {
  const get = vi.fn().mockReturnValue(
    of({
      total: 28,
      items: [
        {
          id: 'event',
          actorName: 'مدیر آزمون',
          actorRole: 'SUPER_ADMIN',
          createdAt: '2026-01-01T10:00:00Z',
          operation: 'UPDATE',
          action: 'update',
          entityType: 'Admin',
          entityLabel: 'مدیر',
          before: { role: 'VIEWER' },
          after: { role: 'ADMIN' },
        },
      ],
    }),
  );
  await TestBed.configureTestingModule({
    imports: [AuditPage],
    providers: [{ provide: HttpClient, useValue: { get } }],
  }).compileComponents();
  const fixture = TestBed.createComponent(AuditPage);
  await fixture.whenStable();
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  expect(host.querySelector('summary')?.textContent).toContain('مدیر ارشد');
  expect(host.querySelector('table')?.textContent).toContain('فقط مشاهده');
  expect(host.textContent).not.toMatch(/VIEWER|ADMIN|UPDATE|چاپ|اکسل/);
  const page = fixture.componentInstance;
  page.filters.actor = 'مدیر';
  page.filters.from = '2026-01-01';
  await page.load(1, true);
  page.filters.actor = '';
  await page.load(2);
  expect(get).toHaveBeenLastCalledWith('/api/admin/audit-logs', {
    params: expect.objectContaining({
      page: 2,
      actor: 'مدیر',
      from: '2026-01-01T00:00:00+03:30',
    }),
  });
});
