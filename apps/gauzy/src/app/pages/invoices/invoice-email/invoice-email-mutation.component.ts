import { Component, ChangeDetectionStrategy } from '@angular/core';
import { TranslationBaseComponent } from '@gauzy/ui-core/i18n';
import { OnInit } from '@angular/core';
import { IInvoice, InvoiceStatusTypesEnum, IInvoiceItem } from '@gauzy/contracts';
import { TranslateService } from '@ngx-translate/core';
import { UntypedFormGroup, UntypedFormBuilder, Validators } from '@angular/forms';
import { NbDialogRef } from '@nebular/theme';
import { InvoiceEstimateHistoryService, InvoicesService, Store, ToastrService } from '@gauzy/ui-core/core';

@Component({
    selector: 'ga-invoice-email',
    templateUrl: './invoice-email-mutation.component.html',
    styleUrls: ['./invoice-email-mutation.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class InvoiceEmailMutationComponent extends TranslationBaseComponent implements OnInit {
	invoice: IInvoice;
	form: UntypedFormGroup;
	isEstimate: boolean;
	invoiceItems: IInvoiceItem[];
	createdInvoice: IInvoice;
	/** Runs once the address is confirmed, before the email leaves. When it answers false, no email is sent. */
	beforeSend?: () => Promise<boolean>;
	/** The email is being sent: the dialog cannot be cancelled meanwhile, or the list behind would miss it (#12011). */
	sending = false;
	/** The email went out: closing the dialog still brings the list up to date, even after a later step failed. */
	private sent = false;
	/** Ends with the send on its way, if any. */
	private _settled: Promise<void> = Promise.resolve();

	constructor(
		public readonly translateService: TranslateService,
		protected readonly dialogRef: NbDialogRef<InvoiceEmailMutationComponent>,
		private readonly fb: UntypedFormBuilder,
		private readonly toastrService: ToastrService,
		private readonly invoiceService: InvoicesService,
		private readonly store: Store,
		private readonly invoiceEstimateHistoryService: InvoiceEstimateHistoryService
	) {
		super(translateService);
	}

	ngOnInit() {
		this.initializeForm();
	}

	initializeForm() {
		this.form = this.fb.group({
			email: ['', Validators.required]
		});
	}

	async sendEmail() {
		if (this.sending) {
			return;
		}
		const { tenantId } = this.store.user;
		const { id: organizationId } = this.invoice.fromOrganization;
		const { email } = this.form.value;

		this.sending = true;
		let settle = (): void => undefined;
		this._settled = new Promise<void>((resolve) => (settle = resolve));
		try {
			if (this.beforeSend) {
				const isReady = await this.beforeSend();
				if (!isReady) {
					return;
				}
			}

			await this.invoiceService.sendEmail(
				email,
				this.invoice.invoiceNumber,
				this.invoice.id ? this.invoice.id : this.createdInvoice.id,
				this.isEstimate,
				organizationId,
				tenantId
			);
			this.sent = true;

			if (this.invoice.id) {
				await this.invoiceService.updateAction(this.invoice.id, {
					status: InvoiceStatusTypesEnum.SENT
				});
			}

			await this.invoiceEstimateSendHistory();

			this.toastrService.success('INVOICES_PAGE.EMAIL.EMAIL_SENT');
			this.dialogRef.close('ok');
		} finally {
			this.sending = false;
			settle();
		}
	}

	/**
	 * Whether the email went out, once a send on its way has ended. Escape and the backdrop close the dialog
	 * without an answer, even mid-send: the list behind asks this instead (#12011).
	 */
	async changed(): Promise<boolean> {
		await this._settled;
		return this.sent;
	}

	async invoiceEstimateSendHistory() {
		const { tenantId } = this.store.user;
		const { id: organizationId } = this.store.selectedOrganization;

		await this.invoiceEstimateHistoryService.add({
			action: this.isEstimate
				? this.getTranslation('INVOICES_PAGE.ESTIMATE_SENT_TO', {
						name: this.form.value.email
				  })
				: this.getTranslation('INVOICES_PAGE.INVOICE_SENT_TO', {
						name: this.form.value.email
				  }),
			invoice: this.createdInvoice ? this.createdInvoice : this.invoice,
			invoiceId: this.createdInvoice ? this.createdInvoice.id : this.invoice.id,
			user: this.store.user,
			userId: this.store.userId,
			organization: this.invoice.fromOrganization,
			organizationId,
			tenantId
		});
	}

	cancel() {
		// Once the email went out, the invoice changed even if its status or history then failed: the list behind
		// still reads it again (#12011)
		this.dialogRef.close(this.sent ? 'ok' : undefined);
	}
}
