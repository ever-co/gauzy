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
 * The email carries a PDF the server makes from the stored invoice. "Save and send email" therefore stores the edit
 * before the email leaves: a price changed from 100 to 120 reaches the client as 120. The page is tested with the
 * real email dialog, over services that keep the order of the calls.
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
		const stored = { alreadyPaid: 0, status: InvoiceStatusTypesEnum.DRAFT as string };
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
			{ getDateFromOrganizationSettings: () => new Date('2026-12-01') } as unknown as OrganizationSettingService
		);
		page.isEstimate = isEstimate;
		page.organization = organization;
		page.invoice = {
			id: 'invoice-1',
			invoiceNumber: 7,
			invoiceDate: new Date('2026-12-01'),
			dueDate: new Date('2026-12-31'),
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

		return { page, dialog, closed, calls, stored, holders, invoices, history, toastr, router };
	}

	it('stores the edited amounts before the email leaves', async () => {
		const { page, dialog, calls, invoices } = openPage();

		const sending = page.sendViaEmail();
		await settle();
		await dialog.sendEmail();
		await sending;

		expect(calls).toEqual([
			'save invoice and lines',
			'INVOICES_PAGE.INVOICES_EDIT_INVOICE',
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

	it('stores nothing when the dialog is cancelled', async () => {
		const { page, dialog, calls, router } = openPage();

		const sending = page.sendViaEmail();
		await settle();
		dialog.cancel();
		await sending;

		expect(calls).toEqual([]);
		expect(router.navigate).not.toHaveBeenCalled();
	});

	it('sends no email when the edit cannot be stored, and says why', async () => {
		const { page, dialog, invoices, toastr, router } = openPage();
		const refusal = new Error('The invoice was not saved');
		invoices.updateWithItems.mockRejectedValueOnce(refusal);

		const sending = page.sendViaEmail();
		await settle();
		await dialog.sendEmail();

		expect(invoices.sendEmail).not.toHaveBeenCalled();
		expect(toastr.danger).toHaveBeenCalledWith(refusal);
		expect(dialog.sending).toBe(false);

		dialog.cancel();
		await sending;

		expect(router.navigate).not.toHaveBeenCalled();
	});

	it('leaves the status as it is until the email went out', async () => {
		const { page, dialog, stored, invoices } = openPage();
		stored.status = InvoiceStatusTypesEnum.PARTIALLY_PAID;
		invoices.sendEmail.mockRejectedValueOnce(new Error('No connection'));

		void page.sendViaEmail();
		await settle();
		await expect(dialog.sendEmail()).rejects.toThrow('No connection');

		expect(invoices.updateWithItems.mock.calls[0][1]).toMatchObject({
			status: InvoiceStatusTypesEnum.PARTIALLY_PAID
		});
		expect(invoices.updateAction).not.toHaveBeenCalled();
	});

	it('stores the edit once when a failed email is sent again', async () => {
		const { page, dialog, invoices } = openPage();
		invoices.sendEmail.mockRejectedValueOnce(new Error('No connection'));

		const sending = page.sendViaEmail();
		await settle();
		await expect(dialog.sendEmail()).rejects.toThrow('No connection');
		await dialog.sendEmail();
		await sending;

		expect(invoices.sendEmail).toHaveBeenCalledTimes(2);
		expect(invoices.updateWithItems).toHaveBeenCalledTimes(1);
	});

	it('goes back to the list when the edit was stored and the failed email is given up', async () => {
		const { page, dialog, invoices, toastr, router } = openPage();
		invoices.sendEmail.mockRejectedValueOnce(new Error('No connection'));

		const sending = page.sendViaEmail();
		await settle();
		await expect(dialog.sendEmail()).rejects.toThrow('No connection');
		dialog.cancel();
		await sending;

		expect(toastr.success).toHaveBeenCalledTimes(1);
		expect(toastr.success).toHaveBeenCalledWith('INVOICES_PAGE.INVOICES_EDIT_INVOICE');
		expect(router.navigate).toHaveBeenCalledTimes(1);
	});

	it('waits for a send on its way when the dialog is closed by Escape or its backdrop', async () => {
		const { page, dialog, closed, invoices, router } = openPage();
		let deliver: () => void;
		invoices.sendEmail.mockImplementationOnce(() => new Promise<void>((resolve) => (deliver = resolve)));

		const sending = page.sendViaEmail();
		await settle();
		const emailing = dialog.sendEmail();
		await settle();
		closed.next(undefined);
		closed.complete();
		await settle();
		expect(router.navigate).not.toHaveBeenCalled();

		deliver();
		await emailing;
		await sending;

		expect(router.navigate).toHaveBeenCalledTimes(1);
	});

	it('sends a renumbered invoice again after its history could not be written the first time', async () => {
		const { page, dialog, invoices, history, toastr } = openPage();
		page.form.patchValue({ invoiceNumber: 8 });
		history.add.mockRejectedValueOnce(new Error('No connection'));

		const sending = page.sendViaEmail();
		await settle();
		await dialog.sendEmail();
		expect(invoices.sendEmail).not.toHaveBeenCalled();

		await dialog.sendEmail();
		await sending;

		expect(invoices.sendEmail).toHaveBeenCalledTimes(1);
		expect(toastr.danger).not.toHaveBeenCalledWith('INVOICES_PAGE.INVOICE_NUMBER_DUPLICATE');
	});

	it('refuses a number another invoice took while the dialog was open', async () => {
		const { page, dialog, holders, invoices, toastr } = openPage();
		page.form.patchValue({ invoiceNumber: 8 });

		void page.sendViaEmail();
		await settle();
		holders.set(8, 'invoice-2');
		await dialog.sendEmail();

		expect(toastr.danger).toHaveBeenCalledWith('INVOICES_PAGE.INVOICE_NUMBER_DUPLICATE');
		expect(invoices.updateWithItems).not.toHaveBeenCalled();
		expect(invoices.sendEmail).not.toHaveBeenCalled();
	});
});
