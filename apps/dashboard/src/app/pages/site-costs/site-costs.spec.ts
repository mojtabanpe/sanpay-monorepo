import { toast } from '@spartan-ng/brain/sonner';
import { TestBed } from '@angular/core/testing';
import { SiteCost } from '@sanpay/models';
import { AdminApiService } from '../../core/admin-api.service';
import { ConfirmService } from '../../core/confirm';
import { SiteCostsPage } from './site-costs';

const row: SiteCost = {
  id: 'c1',
  title: 'رفع باگ درگاه',
  description: 'اصلاح خطای 500',
  period: 'WARRANTY',
  amount: 250000,
  workDate: '2026-12-30T00:00:00.000Z',
  status: 'UNPAID',
  paidAt: null,
  note: 'RFC-12',
  createdAt: '2026-12-30T00:00:00.000Z',
  updatedAt: '2026-12-30T00:00:00.000Z',
};

const listResponse = {
  items: [row],
  summary: { totalAmount: 250000, paidAmount: 0, unpaidAmount: 250000, count: 1 },
};

async function setup() {
  const api = {
    siteCosts: vi.fn().mockResolvedValue(listResponse),
    createSiteCost: vi.fn().mockResolvedValue(row),
    updateSiteCost: vi.fn().mockResolvedValue({ ...row, status: 'PAID' }),
    deleteSiteCost: vi.fn().mockResolvedValue({ ok: true }),
  };
  const confirm = { ask: vi.fn().mockResolvedValue(true) };
  await TestBed.configureTestingModule({
    imports: [SiteCostsPage],
    providers: [
      { provide: AdminApiService, useValue: api },
      { provide: ConfirmService, useValue: confirm },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(SiteCostsPage);
  await fixture.whenStable();
  fixture.detectChanges();
  return { api, confirm, fixture, host: fixture.nativeElement as HTMLElement };
}

describe('dashboard site costs page', () => {
  beforeEach(() => {
    vi.spyOn(toast, 'error');
    // jsdom has no ResizeObserver; the date-picker width directive needs one.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('loads the list and renders summary cards and rows', async () => {
    const { api, host } = await setup();
    expect(api.siteCosts).toHaveBeenCalledWith({ period: undefined, status: undefined });
    expect(host.textContent).toContain('هزینه‌های سایت');
    expect(host.textContent).toContain('رفع باگ درگاه');
    expect(host.textContent).toContain('۲۵۰٬۰۰۰ ریال');
    expect(host.textContent).toContain('پرداخت‌نشده');
  });

  it('toggleStatus flips UNPAID to PAID through the API', async () => {
    const { api, fixture, host } = await setup();
    const button = [...host.querySelectorAll('button')].find(
      (item) => item.textContent?.trim() === 'پرداخت‌شده',
    );
    if (!button) throw new Error('toggle status button is missing');
    button.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api.updateSiteCost).toHaveBeenCalledWith('c1', { status: 'PAID' });
  });

  it('save rejects an empty title without calling the API', async () => {
    const { api, fixture, host } = await setup();
    const newButton = [...host.querySelectorAll('button')].find(
      (item) => item.textContent?.trim() === 'هزینهٔ جدید',
    );
    if (!newButton) throw new Error('new cost button is missing');
    newButton.click();
    await fixture.whenStable();
    fixture.detectChanges();
    // دیالوگ داخل overlay روی body رندر می‌شود، نه host
    const saveButton = [...document.body.querySelectorAll('button')].find(
      (item) => item.textContent?.trim() === 'ثبت هزینه',
    );
    if (!saveButton) throw new Error('save button is missing');
    saveButton.click();
    await fixture.whenStable();
    expect(api.createSiteCost).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      'عنوان هزینه را وارد کنید',
      expect.any(Object),
    );
  });

  it('save parses Persian-digit amount and creates the cost', async () => {
    const { api, fixture, host } = await setup();
    const newButton = [...host.querySelectorAll('button')].find(
      (item) => item.textContent?.trim() === 'هزینهٔ جدید',
    );
    if (!newButton) throw new Error('new cost button is missing');
    newButton.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const titleInput = document.body.querySelector('#sc-title') as HTMLInputElement;
    const amountInput = document.body.querySelector('#sc-amount') as HTMLInputElement;
    titleInput.value = ' رفع باگ ';
    titleInput.dispatchEvent(new Event('input'));
    amountInput.value = '۲۵۰۰۰۰';
    amountInput.dispatchEvent(new Event('input'));
    // تاریخ از date-picker می‌آید؛ اینجا مستقیم در state مولفه set می‌شود
    const component = fixture.componentInstance as unknown as {
      form: { set: (value: unknown) => void };
      save: () => Promise<void>;
    };
    component.form.set({
      title: ' رفع باگ ',
      description: '',
      period: 'WARRANTY',
      amount: '۲۵۰۰۰۰',
      workDateIso: '2026-12-30',
      note: '',
    });
    await component.save();
    await fixture.whenStable();
    expect(api.createSiteCost).toHaveBeenCalledWith({
      title: 'رفع باگ',
      description: undefined,
      period: 'WARRANTY',
      amount: 250000,
      workDate: '2026-12-30',
      note: undefined,
    });
  });

  it('delete asks for confirmation and removes the row', async () => {
    const { api, confirm, fixture, host } = await setup();
    const deleteButton = [...host.querySelectorAll('button')].find(
      (item) => item.textContent?.trim() === 'حذف',
    );
    if (!deleteButton) throw new Error('delete button is missing');
    deleteButton.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(confirm.ask).toHaveBeenCalled();
    expect(api.deleteSiteCost).toHaveBeenCalledWith('c1');
  });
});
