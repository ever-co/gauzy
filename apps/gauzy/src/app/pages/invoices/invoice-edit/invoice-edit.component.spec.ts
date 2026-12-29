import { UntypedFormBuilder } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { NbDialogRef, NbDialogService } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import {
	DiscountTaxTypeEnum,
	IInvoice,
	IInvoiceFindInput,
	IInvoiceItemCreateInput,
	IInvoiceUpdateInput,
	IOrganization,
	InvoiceStatusTypesEnum,
	InvoiceTypeEnum
} from '@gauzy/contracts';
import {
	InvoiceEstimateHistoryService,
	InvoicesService,
	OrganizationSettingService,
	Store,
	ToastrService,
	TranslatableService
} from '@gauzy/ui-core/core';
import { InvoiceEmailMutationComponent } from '../invoice-email/invoice-email-mutation.component';
import { InvoiceEditComponent } from './invoice-edit.component';

/**
 * The dialog's preview and the PDF of the email are both made by the server from the stored invoice. "Save and send
 * email" therefore stores the edit before the dialog opens: a price changed from 100 to 120 is previewed as 120, and
 * reaches the client as 120. The page is tested with the real dialog, over services that keep the order of the calls.
 */
describe('InvoiceEditComponent, save and send email', () => {
	const organization = { id: 'org-1', tenantId: 'tenant-1' } as IOrganization;

	const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

	/** The edit page of a draft of 100 whose only line was just changed to 120. */
	function openPage({ isEstimate = false } = {}) {
		const calls: string[] = [];
		const translate = { instant: (key: string) => key } as unknown as TranslateService;
		const store = {
			user: { id: 'user-1', tenantId: 'tenant-1' },
			userId: 'user-1',
			selectedOrganization: organization
		};
		const stored = {
			alreadyPaid: 0,
			status: InvoiceStatusTypesEnum.DRAFT as string,
			updatedAt: '2026-12-01T09:00:00.000Z'
		};
		/** Which invoice holds each number, as the server knows it. */
		const holders = new Map<number, string>([[7, 'invoice-1']]);
		const invoices = {
			getAll: jest.fn(async ({ invoiceNumber }: IInvoiceFindInput) => {
				const id = holders.get(+invoiceNumber);
				return { items: id ? [{ id, invoiceNumber }] : [] };
			}),
			getById: jest.fn(async () => ({ ...stored })),
			updateWithItems: jest.fn<Promise<void>, [string, IInvoiceUpdateInput, IInvoiceItemCreateInput[]]>(
				async (id, { invoiceNumber }) => {
					calls.push('save invoice and lines');
					holders.set(invoiceNumber, id);
				}
			),
			sendEmail: jest.fn(async () => void calls.push('send email')),
			updateAction: jest.fn<Promise<void>, [string, Partial<IInvoice>]>(
				async () => void calls.push('mark as sent')
			)
		};
		const history = { add: jest.fn(async ({ action }: { action: string }) => void calls.push(action)) };
		const toastr = { success: jest.fn(), danger: jest.fn(), warning: jest.fn() };
		const router = { navigate: jest.fn() };

		const closed = new Subject<string | undefined>();
		const dialog = new InvoiceEmailMutationComponent(
			translate,
			{
				close: (answer?: string) => {
					closed.next(answer);
					closed.complete();
				}
			} as unknown as NbDialogRef<InvoiceEmailMutationComponent>,
			new UntypedFormBuilder(),
			toastr as unknown as ToastrService,
			invoices as unknown as InvoicesService,
			store as unknown as Store,
			history as unknown as InvoiceEstimateHistoryService
		);
		const dialogs = {
			open: jest.fn((_component: unknown, { context }: { context: Partial<InvoiceEmailMutationComponent> }) => {
				calls.push('open dialog');
				Object.assign(dialog, context);
				dialog.ngOnInit();
				dialog.form.setValue({ email: 'client@example.com' });
				return { onClose: closed.asObservable(), componentRef: { instance: dialog } };
			})
		};

		const page = new InvoiceEditComponent(
			store as unknown as Store,
			router as unknown as Router,
			new UntypedFormBuilder(),
			translate,
			invoices as unknown as InvoicesService,
			toastr as unknown as ToastrService,
			{} as ActivatedRoute,
			dialogs as unknown as NbDialogService,
			history as unknown as InvoiceEstimateHistoryService,
			{} as TranslatableService,
			{ getDateFromOrganizationSettings: () => new Date(2026, 11, 1) } as unknown as OrganizationSettingService
		);
		page.isEstimate = isEstimate;
		page.organization = organization;
		page.invoice = {
			id: 'invoice-1',
			invoiceNumber: 7,
			invoiceDate: new Date(2026, 11, 1),
			dueDate: new Date(2026, 11, 31),
			currency: 'EUR',
			discountValue: 0,
			discountType: DiscountTaxTypeEnum.PERCENT,
			tax: 0,
			taxType: DiscountTaxTypeEnum.PERCENT,
			tax2: 0,
			tax2Type: DiscountTaxTypeEnum.PERCENT,
			terms: '',
			tags: [],
			toContact: { id: 'contact-1', name: 'Example client' },
			fromOrganization: organization,
			invoiceType: InvoiceTypeEnum.DETAILED_ITEMS,
			status: InvoiceStatusTypesEnum.DRAFT,
			alreadyPaid: 0
		} as unknown as IInvoice;
		page.initializeForm();
		page.updateValueAndValidity(page.invoice);
		page.smartTableSource.load([{ description: 'Design', price: 120, quantity: 1, totalValue: 120 }]);
		page.total = 120;

		return { page, dialog, closed, calls, stored, holders, invoices, toastr, router, dialogs };
	}

	it('stores the edited amounts before the dialog previews them and the email leaves', async () => {
		const { page, dialog, calls, invoices } = openPage();

		const sending = page.sendViaEmail();
		await settle();
		await dialog.sendEmail();
		await sending;

		expect(calls).toEqual([
			'save invoice and lines',
			'INVOICES_PAGE.INVOICES_EDIT_INVOICE',
			'open dialog',
			'send email',
			'mark as sent',
			'INVOICES_PAGE.INVOICE_SENT_TO'
		]);
		const [id, changes, lines] = invoices.updateWithItems.mock.calls[0];
		expect(id).toBe('invoice-1');
		expect(changes).toMatchObject({ totalValue: 120 });
		expect(lines).toMatchObject([{ price: 120, totalValue: 120 }]);
	});

	it.each([
		{ isEstimate: false, list: '/pages/accounting/invoices' },
		{ isEstimate: true, list: '/pages/accounting/invoices/estimates' }
	])('goes back to $list once the email is sent', async ({ isEstimate, list }) => {
		const { page, dialog, invoices, router } = openPage({ isEstimate });

		const sending = page.sendViaEmail();
		await settle();
		await dialog.sendEmail();
		await sending;

		expect(invoices.updateAction).toHaveBeenCalledWith('invoice-1', { status: InvoiceStatusTypesEnum.SENT });
		expect(router.navigate).toHaveBeenCalledTimes(1);
		expect(router.navigate).toHaveBeenCalledWith([list], { queryParams: { date: '12-01-2026' } });
	});

	it('stays on the page when the dialog is cancelled, and says the edit is saved', async () => {
		const { page, dialog, invoices, toastr, router } = openPage();

		const sending = page.sendViaEmail();
		await settle();
		dialog.cancel();
		await sending;

		expect(toastr.success).toHaveBeenCalledTimes(1);
		expect(toastr.success).toHaveBeenCalledWith('INVOICES_PAGE.INVOICES_EDIT_INVOICE');
		expect(invoices.sendEmail).not.toHaveBeenCalled();
		expect(router.navigate).not.toHaveBeenCalled();
	});

	it('keeps the stored status until the email went out', async () => {
		const { page, dialog, stored, invoices } = openPage();
		stored.status = InvoiceStatusTypesEnum.PARTIALLY_PAID;

		const sending = page.sendViaEmail();
		await settle();
		dialog.cancel();
		await sending;

		expect(invoices.updateWithItems.mock.calls[0][1]).toMatchObject({
			status: InvoiceStatusTypesEnum.PARTIALLY_PAID
		});
		expect(invoices.updateAction).not.toHaveBeenCalled();
	});

	it('opens no dialog when the edit cannot be stored, and says why', async () => {
		const { page, dialogs, invoices, toastr, router } = openPage();
		const refusal = new Error('The invoice was not saved');
		invoices.updateWithItems.mockRejectedValueOnce(refusal);

		await page.sendViaEmail();

		expect(toastr.danger).toHaveBeenCalledWith(refusal);
		expect(toastr.success).not.toHaveBeenCalled();
		expect(dialogs.open).not.toHaveBeenCalled();
		expect(router.navigate).not.toHaveBeenCalled();
	});

	/** Someone records a payment of 50 right after the page has read the invoice: its first save comes too late. */
	function payBeforeTheSave({ stored, invoices }: ReturnType<typeof openPage>) {
		invoices.updateWithItems.mockImplementationOnce(async () => {
			stored.alreadyPaid = 50;
			stored.status = InvoiceStatusTypesEnum.PARTIALLY_PAID;
			stored.updatedAt = '2026-12-01T09:00:05.000Z';
			throw { status: 409 };
		});
	}

	it('keeps a payment recorded while the edit was on its way, and emails the invoice with it', async () => {
		const opened = openPage();
		const { page, dialog, dialogs, invoices, toastr } = opened;
		payBeforeTheSave(opened);

		const sending = page.sendViaEmail();
		await settle();
		dialog.cancel();
		await sending;

		const saves = invoices.updateWithItems.mock.calls.map(([, changes]) => changes);
		expect(saves).toMatchObject([
			{ expectedUpdatedAt: '2026-12-01T09:00:00.000Z', alreadyPaid: 0 },
			{
				expectedUpdatedAt: '2026-12-01T09:00:05.000Z',
				alreadyPaid: 50,
				amountDue: 70,
				status: InvoiceStatusTypesEnum.PARTIALLY_PAID
			}
		]);
		expect(dialogs.open).toHaveBeenCalledTimes(1);
		expect(dialog.invoice).toMatchObject({ alreadyPaid: 50, amountDue: 70 });
		expect(toastr.danger).not.toHaveBeenCalled();
	});

	it('keeps such a payment when the page only saves', async () => {
		const opened = openPage();
		payBeforeTheSave(opened);

		await opened.page.updateInvoice(InvoiceStatusTypesEnum.DRAFT);

		expect(opened.invoices.updateWithItems).toHaveBeenCalledTimes(2);
		expect(opened.invoices.updateWithItems.mock.calls[1][1]).toMatchObject({ alreadyPaid: 50, amountDue: 70 });
		expect(opened.router.navigate).toHaveBeenCalledTimes(1);
	});

	it('gives up on an invoice that changes before every save, and says why', async () => {
		const { page, dialogs, invoices, toastr } = openPage();
		const refusal = { status: 409 };
		invoices.updateWithItems.mockRejectedValue(refusal);

		await page.sendViaEmail();

		expect(invoices.updateWithItems).toHaveBeenCalledTimes(3);
		expect(toastr.danger).toHaveBeenCalledWith(refusal);
		expect(dialogs.open).not.toHaveBeenCalled();
	});

	it('says why when the page only saves and the invoice cannot be stored', async () => {
		const { page, invoices, toastr, router } = openPage();
		const refusal = { status: 409 };
		invoices.updateWithItems.mockRejectedValue(refusal);

		await expect(page.updateInvoice(InvoiceStatusTypesEnum.DRAFT)).rejects.toBe(refusal);

		expect(invoices.updateWithItems).toHaveBeenCalledTimes(3);
		expect(toastr.danger).toHaveBeenCalledWith(refusal);
		expect(router.navigate).not.toHaveBeenCalled();
	});

	it('is busy until the edit is stored, so a second click stores nothing more', async () => {
		const { page, dialog, dialogs, invoices } = openPage();
		let store: () => void;
		invoices.updateWithItems.mockImplementationOnce(() => new Promise<void>((resolve) => (store = resolve)));

		const sending = page.sendViaEmail();
		await settle();
		expect(page.loading).toBe(true);
		await page.sendViaEmail();

		store();
		await settle();
		expect(page.loading).toBe(false);
		dialog.cancel();
		await sending;

		expect(invoices.updateWithItems).toHaveBeenCalledTimes(1);
		expect(dialogs.open).toHaveBeenCalledTimes(1);
	});

	it('can be used again when the edit cannot be stored', async () => {
		const { page, invoices } = openPage();
		invoices.updateWithItems.mockRejectedValueOnce(new Error('The invoice was not saved'));

		await page.sendViaEmail();

		expect(page.loading).toBe(false);
	});

	it('stores a renumbered invoice again after its dialog was cancelled', async () => {
		const { page, dialog, dialogs, invoices, toastr } = openPage();
		page.form.patchValue({ invoiceNumber: 8 });

		const sending = page.sendViaEmail();
		await settle();
		dialog.cancel();
		await sending;
		await page.updateInvoice(InvoiceStatusTypesEnum.DRAFT);

		expect(dialogs.open).toHaveBeenCalledTimes(1);
		expect(invoices.updateWithItems).toHaveBeenCalledTimes(2);
		expect(toastr.danger).not.toHaveBeenCalled();
	});

	it('refuses the number of another invoice', async () => {
		const { page, holders, dialogs, invoices, toastr } = openPage();
		holders.set(8, 'invoice-2');
		page.form.patchValue({ invoiceNumber: 8 });

		await page.sendViaEmail();

		expect(toastr.danger).toHaveBeenCalledWith('INVOICES_PAGE.INVOICE_NUMBER_DUPLICATE');
		expect(invoices.updateWithItems).not.toHaveBeenCalled();
		expect(dialogs.open).not.toHaveBeenCalled();
	});

	it('records an invoiced remaining amount once, however often the page saves', async () => {
		const { page, dialog, calls, invoices } = openPage();
		page.isRemainingAmount = 'true';

		const sending = page.sendViaEmail();
		await settle();
		dialog.cancel();
		await sending;
		await page.updateInvoice(InvoiceStatusTypesEnum.DRAFT);

		const recorded = calls.filter((call) => call === 'INVOICES_PAGE.INVOICED_REMAINING_AMOUNT');
		expect(recorded).toHaveLength(1);
		expect(invoices.updateWithItems.mock.calls[1][1]).toMatchObject({ hasRemainingAmountInvoiced: true });
	});

	it('sends no second email while the first one leaves behind a dialog closed by Escape', async () => {
		const { page, dialog, dialogs, closed, invoices } = openPage();
		let leave: () => void;
		invoices.sendEmail.mockImplementationOnce(() => new Promise<void>((resolve) => (leave = resolve)));

		const sending = page.sendViaEmail();
		await settle();
		const emailing = dialog.sendEmail();
		closed.next(undefined);
		closed.complete();
		await settle();
		expect(page.loading).toBe(true);
		await page.sendViaEmail();

		leave();
		await emailing;
		await sending;
		expect(page.loading).toBe(false);
		expect(dialogs.open).toHaveBeenCalledTimes(1);
		expect(invoices.updateWithItems).toHaveBeenCalledTimes(1);
	});

	it('stays on the page when the dialog is closed by Escape or its backdrop while the email leaves', async () => {
		const { page, dialog, closed, router } = openPage();

		const sending = page.sendViaEmail();
		await settle();
		const emailing = dialog.sendEmail();
		closed.next(undefined);
		closed.complete();
		await emailing;
		await sending;

		expect(router.navigate).not.toHaveBeenCalled();
	});
});
