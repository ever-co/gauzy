import { Component, OnInit, OnDestroy, Input, ChangeDetectionStrategy } from '@angular/core';
import { UntypedFormGroup, UntypedFormBuilder, Validators } from '@angular/forms';
import { TranslateService } from '@ngx-translate/core';
import { filter, tap } from 'rxjs/operators';
import { firstValueFrom } from 'rxjs';
import { Cell, LocalDataSource } from 'angular2-smart-table';
import { Router, ActivatedRoute } from '@angular/router';
import { NbDialogService } from '@nebular/theme';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import {
	BaseEntityEnum,
	IInvoice,
	IInvoiceUpdateInput,
	IOrganizationContact,
	IInvoiceItem,
	IOrganization,
	InvoiceTypeEnum,
	DiscountTaxTypeEnum,
	ITag,
	IInvoiceItemCreateInput,
	IEmployee,
	IOrganizationProject,
	ITask,
	IProduct,
	IExpense,
	TaxCalculationTypeEnum
} from '@gauzy/contracts';
import { compareDate, distinctUntilChange, extractNumber } from '@gauzy/ui-core/common';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import * as moment from 'moment';
import { InvoiceEmailMutationComponent } from '../invoice-email/invoice-email-mutation.component';
import { calculateInvoiceFormTotals, taxCalculationTypeMatters } from '../invoice-totals';
import {
	InvoiceEstimateHistoryService,
	InvoicesService,
	OrganizationSettingService,
	TranslatableService
} from '@gauzy/ui-core/core';
import {
	InvoiceApplyTaxDiscountComponent,
	InvoiceEmployeesSelectorComponent,
	InvoiceExpensesSelectorComponent,
	InvoiceProductsSelectorComponent,
	InvoiceProjectsSelectorComponent,
	InvoiceTasksSelectorComponent
} from '../table-components';
import { any } from 'underscore';
import { IPaginationBase, PaginationFilterBaseComponent } from '@gauzy/ui-core/shared';

/** How many times a save reads the invoice again when another write changed it first. */
const SAVE_ATTEMPTS = 3;

@UntilDestroy({ checkProperties: true })
@Component({
    selector: 'ga-invoice-edit',
    templateUrl: './invoice-edit.component.html',
    styleUrls: ['./invoice-edit.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class InvoiceEditComponent extends PaginationFilterBaseComponent implements OnInit, OnDestroy {
	shouldLoadTable = false;
	invoiceId: string;
	settingsSmartTable: object;
	smartTableSource = new LocalDataSource();
	form: UntypedFormGroup;
	invoice: IInvoice;
	organization: IOrganization;

	/**
	 * Entity type the record-side Documents panel attaches to. An estimate is an
	 * `Invoice` row with `isEstimate` set, so both share one `DocumentLink.entity`.
	 */
	public readonly documentEntity = BaseEntityEnum.Invoice;
	itemsToDelete: string[] = [];
	invoiceItems: IInvoiceItem[] = [];
	selectedOrganizationContact: IOrganizationContact;
	duplicate: boolean;
	discountAfterTax: boolean;
	subtotal = 0;
	total = 0;
	loading: boolean;
	selectedLanguage: string;
	discountTaxTypes = Object.values(DiscountTaxTypeEnum);
	taxCalculationTypes = Object.values(TaxCalculationTypeEnum);

	/** Whether the Simple/Compound choice changes the total for the selected tax types (and so is shown). */
	get showTaxCalculationType(): boolean {
		return taxCalculationTypeMatters(this.form?.get('taxType')?.value, this.form?.get('tax2Type')?.value);
	}
	isRemainingAmount: string;
	alreadyPaid: number;
	amountDue: number;
	selectedItem = {
		data: any,
		isSelected: false
	};

	get currency() {
		return this.form.get('currency');
	}

	private _isEstimate = false;
	@Input() set isEstimate(val: boolean) {
		this._isEstimate = val;
	}
	get isEstimate() {
		return this._isEstimate;
	}

	/**
	 * Label persisted into `DocumentLink.metadata.label` when a document is attached,
	 * so the Documents hub can name this record without re-fetching it.
	 *
	 * @param invoice The invoice being edited.
	 * @returns The invoice number prefixed with `#`, falling back to the id.
	 */
	documentLabel(invoice: IInvoice): string {
		return `#${invoice?.invoiceNumber ?? invoice?.id}`;
	}

	constructor(
		private readonly store: Store,
		private readonly router: Router,
		private readonly fb: UntypedFormBuilder,
		private readonly translate: TranslateService,
		private readonly invoicesService: InvoicesService,
		private readonly toastrService: ToastrService,
		private readonly route: ActivatedRoute,
		private readonly dialogService: NbDialogService,
		private readonly invoiceEstimateHistoryService: InvoiceEstimateHistoryService,
		private readonly translatableService: TranslatableService,
		private readonly organizationSettingService: OrganizationSettingService
	) {
		super(translate);
	}

	ngOnInit() {
		this._applyTranslationOnSmartTable();
		this.initializeForm();
		this.route.paramMap
			.pipe(
				tap((params) => (this.invoiceId = params.get('id'))),
				untilDestroyed(this)
			)
			.subscribe();
		this.route.queryParamMap.pipe(untilDestroyed(this)).subscribe((params) => {
			const paramsObj = params['params'];
			if (Object.keys(paramsObj).length) {
				this.isRemainingAmount = params.get('remainingAmount');
			}
		});
		this.invoicesService.currentData
			.pipe(
				tap((response) => (this.duplicate = response)),
				untilDestroyed(this)
			)
			.subscribe();
		this.selectedLanguage = this.translateService.getCurrentLang();
		this.translateService.onLangChange.pipe(untilDestroyed(this)).subscribe((languageEvent) => {
			this.selectedLanguage = languageEvent.lang;
		});
		this.store.selectedOrganization$
			.pipe(
				filter((organization) => !!organization),
				distinctUntilChange(),
				tap(() => (this.loading = true)),
				tap((organization) => (this.organization = organization)),
				tap(() => this.getInvoiceById()),
				untilDestroyed(this)
			)
			.subscribe();
		this.subject$
			.pipe(
				tap(() => {
					const { activePage, itemsPerPage } = this.getPagination();
					this.smartTableSource.setPaging(activePage, itemsPerPage, false);
					this.smartTableSource.refresh();
				})
			)
			.subscribe();
		this.pagination$
			.pipe(
				distinctUntilChange(),
				tap(() => this.subject$.next(true)),
				untilDestroyed(this)
			)
			.subscribe();
	}

	getInvoiceById() {
		const { tenantId } = this.store.user;
		const { id: organizationId } = this.organization;

		this.invoicesService
			.getById(
				this.invoiceId,
				[
					'invoiceItems',
					'invoiceItems.employee',
					'invoiceItems.employee.user',
					'invoiceItems.project',
					'invoiceItems.product',
					'invoiceItems.expense',
					'invoiceItems.task',
					'tags',
					'toContact',
					'fromOrganization'
				],
				{ tenantId, organizationId }
			)
			.then(async (invoice: IInvoice) => {
				this.invoice = invoice;
				this.invoiceItems = invoice.invoiceItems;
				this.selectedOrganizationContact = invoice.toContact;
				this.discountAfterTax = invoice.fromOrganization.discountAfterTax;

				await this._loadOrganizationData();
				this.updateValueAndValidity(invoice);
			})
			.finally(() => {
				this.loading = false;
			});
	}

	initializeForm() {
		this.form = this.fb.group({
			id: ['', Validators.required],
			invoiceDate: [this.organizationSettingService.getDateFromOrganizationSettings(), Validators.required],
			invoiceNumber: ['', Validators.compose([Validators.required, Validators.min(1)])],
			dueDate: ['', Validators.required],
			discountValue: ['', Validators.compose([Validators.required, Validators.min(0)])],
			tax: ['', Validators.compose([Validators.required, Validators.min(0)])],
			tax2: ['', Validators.compose([Validators.required, Validators.min(0)])],
			terms: [],
			organizationContact: ['', Validators.required],
			currency: ['', Validators.required],
			discountType: [],
			taxType: [],
			tax2Type: [],
			taxCalculationType: [TaxCalculationTypeEnum.SIMPLE],
			tags: []
		});
	}

	updateValueAndValidity(invoice: IInvoice) {
		this.form.setValue({
			id: invoice.id,
			invoiceNumber: invoice.invoiceNumber,
			invoiceDate: new Date(invoice.invoiceDate),
			dueDate: new Date(invoice.dueDate),
			discountValue: invoice.discountValue,
			tax: invoice.tax,
			tax2: invoice.tax2,
			terms: invoice.terms,
			organizationContact: invoice.toContact,
			currency: invoice.currency,
			discountType: invoice.discountType,
			taxType: invoice.taxType,
			tax2Type: invoice.tax2Type,
			// Invoices saved before the type was stored have none: they were always recalculated as SIMPLE.
			taxCalculationType: invoice.taxCalculationType ?? TaxCalculationTypeEnum.SIMPLE,
			tags: invoice.tags
		});
		this.form.updateValueAndValidity();
	}

	/**
	 * A figure with the record’s currency in front of it, and nothing at all when
	 * there is no figure yet.
	 *
	 * Every column’s prepare function also runs on the EMPTY add row, and it feeds
	 * the inline editor as well as the cell — which is why an untouched add row used
	 * to open with "BGN undefined" already typed into the price box and "BGN NaN" in
	 * the total beside it.
	 */
	private formatMoney(value: any): string {
		const amount = Number(value);
		if (value === null || value === undefined || value === '' || !Number.isFinite(amount)) {
			return '';
		}
		return `${this.currency.value} ${value}`;
	}

	async loadSmartTable() {
		const pagination: IPaginationBase = this.getPagination();
		this.settingsSmartTable = {
			selectedRowIndex: -1,
			// No `mode: 'external'` (the default is 'inline'). In external mode the
			// library stops acting on the Add, Edit and Delete TRIGGERS itself and
			// emits `create` / `edit` / `delete` for the host to handle. This form
			// bound only `edit` — so the add button opened no row and the row's own
			// delete button did nothing, while the `createConfirm` and `deleteConfirm`
			// handlers below, both written against the inline flow (they resolve the
			// grid's deferred), could never be reached. Inline is what those handlers
			// expect and what the Add form beside this one has always run.
			pager: {
				display: false,
				perPage: pagination ? pagination.itemsPerPage : 10
			},
			actions: { add: false, edit: true, delete: true },
			// The old '<i class="nb-*">' markup relied on Nebular's long-removed icon
			// font, so every row action rendered as a bare colored dot. FontAwesome is
			// loaded globally; native `title` (not nbTooltip) because these strings are
			// injected via [innerHTML], where directives never bind. The OUTLINE set
			// (`far`), so the row actions read like the eva outline icons the rest of
			// the app uses rather than the heavier solid glyphs.
			add: {
				createButtonContent: `<i class="far fa-circle-check" aria-hidden="true" title="${this.getTranslation('BUTTONS.SAVE')}"></i><span class="sr-only">${this.getTranslation('BUTTONS.SAVE')}</span>`,
				cancelButtonContent: `<i class="far fa-circle-xmark" aria-hidden="true" title="${this.getTranslation('BUTTONS.CANCEL')}"></i><span class="sr-only">${this.getTranslation('BUTTONS.CANCEL')}</span>`,
				confirmCreate: true
			},
			edit: {
				editButtonContent: `<i class="far fa-pen-to-square" aria-hidden="true" title="${this.getTranslation('BUTTONS.EDIT')}"></i><span class="sr-only">${this.getTranslation('BUTTONS.EDIT')}</span>`,
				saveButtonContent: `<i class="far fa-circle-check" aria-hidden="true" title="${this.getTranslation('BUTTONS.SAVE')}"></i><span class="sr-only">${this.getTranslation('BUTTONS.SAVE')}</span>`,
				cancelButtonContent: `<i class="far fa-circle-xmark" aria-hidden="true" title="${this.getTranslation('BUTTONS.CANCEL')}"></i><span class="sr-only">${this.getTranslation('BUTTONS.CANCEL')}</span>`,
				confirmSave: true
			},
			delete: {
				deleteButtonContent: `<i class="far fa-trash-can" aria-hidden="true" title="${this.getTranslation('BUTTONS.DELETE')}"></i><span class="sr-only">${this.getTranslation('BUTTONS.DELETE')}</span>`,
				confirmDelete: true
			},
			columns: {}
		};
		let price = {};
		let quantity = {};

		switch (this.invoice.invoiceType) {
			case InvoiceTypeEnum.BY_EMPLOYEE_HOURS:
				this.settingsSmartTable['columns']['selectedItem'] = {
					title: this.getTranslation('INVOICES_PAGE.INVOICE_ITEM.EMPLOYEE'),
					width: '13%',
					editor: {
						type: 'custom',
						component: InvoiceEmployeesSelectorComponent
					},
					valuePrepareFunction: (employee: IEmployee) => {
						return employee?.user?.name || '';
					}
				};
				break;
			case InvoiceTypeEnum.BY_PROJECT_HOURS:
				this.settingsSmartTable['columns']['selectedItem'] = {
					title: this.getTranslation('INVOICES_PAGE.INVOICE_ITEM.PROJECT'),
					width: '13%',
					editor: {
						type: 'custom',
						component: InvoiceProjectsSelectorComponent
					},
					valuePrepareFunction: (project: IOrganizationProject) => {
						return project?.name || '';
					}
				};
				break;
			case InvoiceTypeEnum.BY_TASK_HOURS:
				this.settingsSmartTable['columns']['selectedItem'] = {
					title: this.getTranslation('INVOICES_PAGE.INVOICE_ITEM.TASK'),
					width: '13%',
					editor: {
						type: 'custom',
						component: InvoiceTasksSelectorComponent
					},
					valuePrepareFunction: (task: ITask) => {
						return task?.title || '';
					}
				};
				break;
			case InvoiceTypeEnum.BY_PRODUCTS:
				this.settingsSmartTable['columns']['selectedItem'] = {
					title: this.getTranslation('INVOICES_PAGE.INVOICE_ITEM.PRODUCT'),
					width: '13%',
					editor: {
						type: 'custom',
						component: InvoiceProductsSelectorComponent
					},
					valuePrepareFunction: (product: IProduct) => {
						const translatedName = this.translatableService.getTranslatedProperty(product, 'name');
						return translatedName || '';
					}
				};
				break;
			case InvoiceTypeEnum.BY_EXPENSES:
				this.settingsSmartTable['columns']['selectedItem'] = {
					title: this.getTranslation('INVOICES_PAGE.INVOICE_ITEM.EXPENSE'),
					width: '13%',
					editor: {
						type: 'custom',
						component: InvoiceExpensesSelectorComponent
					},
					valuePrepareFunction: (expense: IExpense) => {
						return expense?.purpose || '';
					}
				};
				break;
			default:
				break;
		}

		if (
			this.invoice.invoiceType === InvoiceTypeEnum.BY_EMPLOYEE_HOURS ||
			this.invoice.invoiceType === InvoiceTypeEnum.BY_PROJECT_HOURS ||
			this.invoice.invoiceType === InvoiceTypeEnum.BY_TASK_HOURS
		) {
			price = {
				title: this.getTranslation('INVOICES_PAGE.INVOICE_ITEM.HOURLY_RATE'),
				type: 'text',
				isFilterable: false,
				width: '13%',
				valuePrepareFunction: (value: IInvoiceItem['price']) => {
					return this.formatMoney(value);
				}
			};
			quantity = {
				title: this.getTranslation('INVOICES_PAGE.INVOICE_ITEM.HOURS_WORKED'),
				type: 'text',
				isFilterable: false,
				width: '13%'
			};
		} else if (
			this.invoice.invoiceType === InvoiceTypeEnum.DETAILED_ITEMS ||
			this.invoice.invoiceType === InvoiceTypeEnum.BY_PRODUCTS ||
			this.invoice.invoiceType === InvoiceTypeEnum.BY_EXPENSES
		) {
			price = {
				title: this.getTranslation('INVOICES_PAGE.INVOICE_ITEM.PRICE'),
				type: 'text',
				isFilterable: false,
				width: '13%',
				valuePrepareFunction: (cell, row) => {
					return this.formatMoney(cell);
				}
			};
			quantity = {
				title: this.getTranslation('INVOICES_PAGE.INVOICE_ITEM.QUANTITY'),
				type: 'text',
				isFilterable: false,
				width: '13%'
			};
		}
		this.settingsSmartTable['columns']['description'] = {
			title: this.getTranslation('INVOICES_PAGE.INVOICE_ITEM.DESCRIPTION'),
			type: 'text',
			width: '13%'
		};
		this.settingsSmartTable['columns']['price'] = price;
		this.settingsSmartTable['columns']['quantity'] = quantity;
		this.settingsSmartTable['columns']['totalValue'] = {
			title: this.getTranslation('INVOICES_PAGE.INVOICE_ITEM.TOTAL_VALUE'),
			type: 'text',
			addable: false,
			editable: false,
			valuePrepareFunction: (value: IInvoiceItem['totalValue'], cell: Cell) => {
				const row = cell.getRow().getData();
				return this.formatMoney(row.quantity * row.price);
			},
			isFilterable: false,
			width: '13%'
		};
		if (this.organization && this.organization.separateInvoiceItemTaxAndDiscount) {
			this.settingsSmartTable['columns']['applyTax'] = {
				title: this.getTranslation('INVOICES_PAGE.APPLY_TAX'),
				editor: {
					type: 'custom',
					component: InvoiceApplyTaxDiscountComponent
				},
				isFilterable: false,
				width: '10%',
				valuePrepareFunction: (isApplied: any) => {
					return isApplied
						? this.getTranslation('INVOICES_PAGE.APPLIED')
						: this.getTranslation('INVOICES_PAGE.NOT_APPLIED');
				}
			};
			this.settingsSmartTable['columns']['applyDiscount'] = {
				title: this.getTranslation('INVOICES_PAGE.APPLY_DISCOUNT'),
				editor: {
					type: 'custom',
					component: InvoiceApplyTaxDiscountComponent
				},
				isFilterable: false,
				width: '10%',
				valuePrepareFunction: (isApplied: any) => {
					return isApplied
						? this.getTranslation('INVOICES_PAGE.APPLIED')
						: this.getTranslation('INVOICES_PAGE.NOT_APPLIED');
				}
			};
		}
	}

	private async _loadOrganizationData() {
		if (!this.organization) {
			return;
		}

		this.loadSmartTable();
		await this.loadInvoiceItemData();
		await this.calculateTotal();
	}

	async updateInvoice(status: string, sendTo?: string) {
		const stored = await this.refreshAlreadyPaid();
		let isSaved: boolean;
		try {
			isSaved = await this.saveOverStored(stored, status, sendTo);
		} catch (error) {
			this.toastrService.danger(error);
			// Rethrown so the caller stops: an invoice that was not saved is not logged as sent.
			throw error;
		}
		if (isSaved) {
			this.showSaved();
			this.goBackToList();
		}
	}

	/**
	 * Saves the edit over the invoice as it was just read. A payment recorded since then has the server refuse the save:
	 * it starts again from a fresh read, so an older amount never replaces that payment.
	 *
	 * @param status The status to save. Left out, the stored one is kept.
	 */
	private async saveOverStored(stored: IInvoice, status?: string, sendTo?: string): Promise<boolean> {
		for (let attempt = 1; ; attempt++) {
			try {
				return await this.saveInvoice(stored, status ?? stored.status, sendTo);
			} catch (error) {
				const hasChangedSinceRead = error?.status === 409;
				if (!hasChangedSinceRead || attempt >= SAVE_ATTEMPTS) {
					throw error;
				}
			}
			stored = await this.refreshAlreadyPaid();
		}
	}

	/** Saves the invoice with its lines. Answers whether it did: a refused edit says why in a toast. */
	private async saveInvoice(stored: IInvoice, status: string, sendTo?: string): Promise<boolean> {
		const tableData = await this.smartTableSource.getAll();
		if (tableData.length) {
			const invoiceData = this.form.value;
			if (
				!invoiceData.invoiceDate ||
				!invoiceData.dueDate ||
				compareDate(invoiceData.invoiceDate, invoiceData.dueDate)
			) {
				this.toastrService.danger('INVOICES_PAGE.INVALID_DATES');
				return false;
			}
			const { tenantId } = this.store.user;
			const { id: organizationId } = this.organization;
			const invoice = await this.invoicesService.getAll({
				invoiceNumber: invoiceData.invoiceNumber,
				organizationId,
				tenantId
			});

			if (invoice.items.length && invoice.items[0].id !== this.invoice.id) {
				this.toastrService.danger('INVOICES_PAGE.INVOICE_NUMBER_DUPLICATE');
				return false;
			}

			const changes: IInvoiceUpdateInput = {
				invoiceNumber: invoiceData.invoiceNumber,
				invoiceDate: moment(invoiceData.invoiceDate).startOf('day').toDate(),
				dueDate: moment(invoiceData.dueDate).endOf('day').toDate(),
				currency: this.currency.value,
				discountValue: invoiceData.discountValue,
				discountType: invoiceData.discountType,
				tax: invoiceData.tax,
				tax2: invoiceData.tax2,
				taxType: invoiceData.taxType,
				tax2Type: invoiceData.tax2Type,
				taxCalculationType: invoiceData.taxCalculationType,
				terms: invoiceData.terms,
				totalValue: +this.total.toFixed(2),
				invoiceType: this.invoice.invoiceType,
				organizationContactId: invoiceData.organizationContact.id,
				toContact: invoiceData.organizationContact,
				organizationId,
				tenantId,
				tags: invoiceData.tags,
				status: status,
				sentTo: sendTo,
				hasRemainingAmountInvoiced:
					this.isRemainingAmount || this.invoice.hasRemainingAmountInvoiced ? true : false,
				alreadyPaid: this.invoice.alreadyPaid,
				amountDue: this.leftToPay(),
				expectedUpdatedAt: stored.updatedAt
			};

			const invoiceItems: IInvoiceItemCreateInput[] = [];
			for (const invoiceItem of tableData) {
				const id = invoiceItem.selectedItem ? invoiceItem.selectedItem.id : null;
				const itemToAdd = {
					description: invoiceItem.description,
					price: Number(invoiceItem.price),
					quantity: Number(invoiceItem.quantity),
					totalValue: invoiceItem.totalValue,
					invoiceId: this.invoice.id,
					applyTax: invoiceItem.applyTax,
					applyDiscount: invoiceItem.applyDiscount,
					organizationId,
					tenantId
				};
				switch (this.invoice.invoiceType) {
					case InvoiceTypeEnum.BY_EMPLOYEE_HOURS:
						itemToAdd['employeeId'] = id;
						break;
					case InvoiceTypeEnum.BY_PROJECT_HOURS:
						itemToAdd['projectId'] = id;
						break;
					case InvoiceTypeEnum.BY_TASK_HOURS:
						itemToAdd['taskId'] = id;
						break;
					case InvoiceTypeEnum.BY_PRODUCTS:
						itemToAdd['productId'] = id;
						break;
					case InvoiceTypeEnum.BY_EXPENSES:
						itemToAdd['expenseId'] = id;
						break;
					default:
						break;
				}

				invoiceItems.push(itemToAdd);
			}

			await this.invoicesService.updateWithItems(this.invoice.id, changes, invoiceItems);

			await this.invoiceEstimateHistoryService.add({
				action: this.isEstimate
					? this.getTranslation('INVOICES_PAGE.INVOICES_EDIT_ESTIMATE')
					: this.getTranslation('INVOICES_PAGE.INVOICES_EDIT_INVOICE'),
				invoice: this.invoice,
				invoiceId: this.invoice.id,
				user: this.store.user,
				userId: this.store.userId,
				organization: this.organization,
				organizationId,
				tenantId
			});

			if (this.isRemainingAmount) {
				await this.invoiceEstimateHistoryService.add({
					action: this.getTranslation('INVOICES_PAGE.INVOICED_REMAINING_AMOUNT'),
					invoice: this.invoice,
					invoiceId: this.invoice.id,
					user: this.store.user,
					userId: this.store.userId,
					organization: this.invoice.fromOrganization,
					organizationId: this.invoice.fromOrganization.id
				});
				// Recorded once: the page stays open when the email is cancelled, and may save again
				this.invoice.hasRemainingAmountInvoiced = true;
				this.isRemainingAmount = null;
			}

			return true;
		} else {
			this.toastrService.warning('INVOICES_PAGE.INVOICE_ITEM.NO_ITEMS');
			return false;
		}
	}

	private showSaved(): void {
		if (this.isEstimate) {
			this.toastrService.success('INVOICES_PAGE.INVOICES_EDIT_ESTIMATE');
		} else {
			this.toastrService.success('INVOICES_PAGE.INVOICES_EDIT_INVOICE');
		}
	}

	/** Goes back to the list, on the invoice's date. */
	private goBackToList(): void {
		const { invoiceDate } = this.form.getRawValue();
		if (this.isEstimate) {
			this.router.navigate(['/pages/accounting/invoices/estimates'], {
				queryParams: {
					date: moment(invoiceDate).format('MM-DD-YYYY')
				}
			});
		} else {
			this.router.navigate(['/pages/accounting/invoices'], {
				queryParams: {
					date: moment(invoiceDate).format('MM-DD-YYYY')
				}
			});
		}
	}

	async sendToContact() {
		if (this.form.value.organizationContact.id) {
			await this.updateInvoice('SENT', this.form.value.organizationContact.id);
			await this.invoiceEstimateHistoryService.add({
				action: this.isEstimate
					? this.getTranslation('INVOICES_PAGE.ESTIMATE_SENT_TO', {
							name: this.form.value.organizationContact.name
					  })
					: this.getTranslation('INVOICES_PAGE.INVOICE_SENT_TO', {
							name: this.form.value.organizationContact.name
					  }),
				invoice: this.invoice,
				invoiceId: this.invoice.id,
				user: this.store.user,
				userId: this.store.userId,
				organization: this.organization,
				organizationId: this.organization.id,
				tenantId: this.organization.tenantId
			});
		} else {
			this.toastrService.warning('INVOICES_PAGE.SEND.NOT_LINKED');
		}
	}

	/** The page is busy until the edit is saved: a second click would save it twice, and later typing would be lost. */
	async sendViaEmail() {
		if (this.loading) {
			return;
		}
		this.loading = true;
		try {
			await this.saveAndEmail();
		} finally {
			this.loading = false;
		}
	}

	private async saveAndEmail(): Promise<void> {
		const stored = await this.refreshAlreadyPaid();
		const tableData = await this.smartTableSource.getAll();
		if (tableData.length) {
			const invoiceData = this.form.value;
			if (
				!invoiceData.invoiceDate ||
				!invoiceData.dueDate ||
				compareDate(invoiceData.invoiceDate, invoiceData.dueDate)
			) {
				this.toastrService.danger('INVOICES_PAGE.INVALID_DATES');
				return;
			}
			const { tenantId } = this.store.user;
			const { id: organizationId } = this.organization;
			const invoiceExists = await this.invoicesService.getAll({
				invoiceNumber: invoiceData.invoiceNumber,
				organizationId,
				tenantId
			});

			if (invoiceExists.items.length && invoiceExists.items[0].id !== this.invoice.id) {
				this.toastrService.danger('INVOICES_PAGE.INVOICE_NUMBER_DUPLICATE');
				return;
			}

			const isSaved = await this.saveBeforeEmail(stored);
			if (!isSaved) {
				return;
			}
			this.showSaved();
			this.loading = false;

			const invoice = {
				id: invoiceData.id,
				invoiceNumber: invoiceData.invoiceNumber,
				invoiceDate: invoiceData.invoiceDate,
				dueDate: invoiceData.dueDate,
				currency: this.currency.value,
				discountValue: invoiceData.discountValue,
				discountType: invoiceData.discountType,
				tax: invoiceData.tax,
				tax2: invoiceData.tax2,
				taxType: invoiceData.taxType,
				tax2Type: invoiceData.tax2Type,
				taxCalculationType: invoiceData.taxCalculationType,
				terms: invoiceData.terms,
				paid: false,
				totalValue: +this.total.toFixed(2),
				toContact: invoiceData.organizationContact,
				organizationContactId: invoiceData.organizationContact.id,
				fromOrganization: this.organization,
				organizationId,
				tenantId,
				invoiceType: this.invoice.invoiceType,
				tags: invoiceData.tags,
				isEstimate: this.isEstimate,
				alreadyPaid: this.invoice.alreadyPaid,
				amountDue: this.leftToPay(),
				hasRemainingAmountInvoiced:
					this.isRemainingAmount || this.invoice.hasRemainingAmountInvoiced ? true : false,
				invoiceItems: []
			};

			const invoiceItems = [];

			for (const invoiceItem of tableData) {
				const itemToAdd = {
					description: invoiceItem.description,
					price: invoiceItem.price,
					quantity: invoiceItem.quantity,
					totalValue: invoiceItem.totalValue,
					applyTax: invoiceItem.applyTax,
					applyDiscount: invoiceItem.applyDiscount,
					organizationId,
					tenantId
				};
				switch (this.invoice.invoiceType) {
					case InvoiceTypeEnum.BY_EMPLOYEE_HOURS:
						itemToAdd['employeeId'] = invoiceItem.selectedItem;
						break;
					case InvoiceTypeEnum.BY_PROJECT_HOURS:
						itemToAdd['projectId'] = invoiceItem.selectedItem;
						break;
					case InvoiceTypeEnum.BY_TASK_HOURS:
						itemToAdd['taskId'] = invoiceItem.selectedItem;
						break;
					case InvoiceTypeEnum.BY_PRODUCTS:
						itemToAdd['productId'] = invoiceItem.selectedItem;
						break;
					case InvoiceTypeEnum.BY_EXPENSES:
						itemToAdd['expenseId'] = invoiceItem.selectedItem;
						break;
					default:
						break;
				}
				invoiceItems.push(itemToAdd);
			}

			invoice.invoiceItems = invoiceItems;

			const dialogRef = this.dialogService.open(InvoiceEmailMutationComponent, {
				context: {
					invoice: invoice,
					isEstimate: this.isEstimate
				}
			});
			const result = await firstValueFrom(dialogRef.onClose);

			if (result) {
				this.goBackToList();
				return;
			}
			// Escape and the backdrop close the dialog even while its email is leaving: the page stays busy until it has.
			this.loading = true;
			await dialogRef.componentRef?.instance?.changed();
		} else {
			this.toastrService.danger('INVOICES_PAGE.INVOICE_ITEM.NO_ITEMS');
		}
	}

	/**
	 * Saves the edit before its email: the dialog's preview and the PDF of the email are both made from the saved invoice.
	 *
	 * The stored status is kept: the dialog marks the invoice as sent once the email went out.
	 */
	private async saveBeforeEmail(stored: IInvoice): Promise<boolean> {
		try {
			return await this.saveOverStored(stored);
		} catch (error) {
			this.toastrService.danger(error);
			return false;
		}
	}

	async loadInvoiceItemData() {
		const items = [];
		let data;
		let subtotal = 0;
		for (const item of this.invoiceItems) {
			data = {
				description: item.description,
				quantity: item.quantity,
				price: item.price,
				totalValue: +item.totalValue,
				id: item.id,
				applyTax: item.applyTax,
				applyDiscount: item.applyDiscount
			};

			switch (this.invoice.invoiceType) {
				case InvoiceTypeEnum.BY_EMPLOYEE_HOURS:
					data['selectedItem'] = item.employee;
					break;
				case InvoiceTypeEnum.BY_PROJECT_HOURS:
					data['selectedItem'] = item.project;
					break;
				case InvoiceTypeEnum.BY_TASK_HOURS:
					data['selectedItem'] = item.task;
					break;
				case InvoiceTypeEnum.BY_PRODUCTS:
					data['selectedItem'] = item.product;
					break;
				case InvoiceTypeEnum.BY_EXPENSES:
					data['selectedItem'] = item.expense;
					break;
				default:
					break;
			}
			subtotal += +item.totalValue;
			items.push(data);
		}

		this.subtotal = subtotal;
		this.smartTableSource.load(items);
		this.shouldLoadTable = true;
	}

	async calculateTotal() {
		const tableData = await this.smartTableSource.getAll();

		// See invoice-totals.ts, shared with the add page. The form carries the stored calculation type, so a
		// compound invoice keeps its total when edited.
		this.total = calculateInvoiceFormTotals(this.form.value, tableData, this.subtotal, this.discountAfterTax).total;

		this.alreadyPaid = +this.invoice.alreadyPaid;
		this.amountDue = this.leftToPay();
		this.setPagination({
			...this.getPagination(),
			totalItems: this.smartTableSource.count()
		});
		this.refreshPagination();
	}

	/**
	 * Reads what is paid by now, so saving does not undo a payment recorded or deleted since the page was opened.
	 * Answers the invoice as it is stored.
	 */
	private async refreshAlreadyPaid(): Promise<IInvoice> {
		const { id: organizationId } = this.organization;
		const { tenantId } = this.store.user;
		try {
			const stored = await this.invoicesService.getById(this.invoice.id, [], { organizationId, tenantId });
			this.invoice.alreadyPaid = stored.alreadyPaid;
			this.alreadyPaid = +stored.alreadyPaid;
			this.amountDue = this.leftToPay();
			return stored;
		} catch (error) {
			this.toastrService.danger(error);
			// Rethrown so the caller stops: nothing is saved with an old amount or logged as sent.
			throw error;
		}
	}

	/** What is left to pay of the total being saved, never below zero, as the invoice's payments page stores it. */
	private leftToPay(): number {
		return +Math.max(0, +this.total.toFixed(2) - (+this.invoice.alreadyPaid || 0)).toFixed(2);
	}

	async onCurrencyChange($event) {
		const tableData = await this.smartTableSource.getAll();
		this.smartTableSource.load(tableData);
	}

	selectOrganizationContact($event) {
		this.selectedOrganizationContact = $event;
	}

	_applyTranslationOnSmartTable() {
		this.translate.onLangChange.pipe(untilDestroyed(this)).subscribe(() => {
			this.loadSmartTable();
		});
	}

	async onCreateConfirm(event) {
		if (
			!isNaN(event.newData.quantity) &&
			!isNaN(extractNumber(event.newData.price)) &&
			event.newData.quantity &&
			event.newData.price &&
			event.newData.description &&
			(event.newData.selectedItem || this.invoice.invoiceType === InvoiceTypeEnum.DETAILED_ITEMS)
		) {
			const newData = { ...event.newData, price: extractNumber(event.newData.price) };
			const itemTotal = +event.newData.quantity * +extractNumber(event.newData.price);
			newData.totalValue = itemTotal;
			this.subtotal += itemTotal;
			await event.confirm.resolve(newData);
			await this.calculateTotal();
		} else {
			this.toastrService.danger('INVOICES_PAGE.INVOICE_ITEM.INVALID_ITEM');
			event.confirm.reject();
		}
	}

	/**
	 *
	 * @param event
	 */
	async onEditConfirm(event) {
		if (
			!isNaN(event.newData.quantity) &&
			!isNaN(extractNumber(event.newData.price)) &&
			event.newData.quantity &&
			event.newData.price &&
			event.newData.description &&
			(event.newData.selectedItem || this.invoice.invoiceType === InvoiceTypeEnum.DETAILED_ITEMS)
		) {
			const newData = { ...event.newData, price: extractNumber(event.newData.price) };
			const oldValue = +event.data.quantity * +event.data.price;
			const newValue = +newData.quantity * +extractNumber(event.newData.price);
			newData.totalValue = newValue;
			if (newValue > oldValue) {
				this.subtotal += newValue - oldValue;
			} else if (oldValue > newValue) {
				this.subtotal -= oldValue - newValue;
			}
			await event.confirm.resolve(newData);
			await this.calculateTotal();
		} else {
			this.toastrService.danger('INVOICES_PAGE.INVOICE_ITEM.INVALID_ITEM');
			event.confirm.reject();
		}
	}

	async onDeleteConfirm(event) {
		if (event.data.id) {
			this.itemsToDelete.push(event.data.id);
		}
		this.subtotal -= +event.data.quantity * +event.data.price;
		// Resolving the grid's deferred is what removes the row; the id above is
		// what deletes it server-side when the form is saved. Same two steps as the
		// Add form, where this line was never commented out.
		await event.confirm.resolve(event.data);
		await this.calculateTotal();
	}

	cancel() {
		if (this.isEstimate) {
			this.router.navigate(['/pages/accounting/invoices/estimates']);
		} else {
			this.router.navigate(['/pages/accounting/invoices']);
		}
	}

	async applyDiscountAfterTax($event) {
		this.discountAfterTax = $event;
		this.calculateTotal();
	}

	payments() {
		if (this.invoice) {
			this.router.navigate([`/pages/accounting/invoices/payments/${this.invoice.id}`]);
		}
	}

	selectedTagsEvent(selectedTags: ITag[]) {
		this.form.get('tags').setValue(selectedTags);
		this.form.get('tags').updateValueAndValidity();
	}

	selectItem(item: any) {
		this.selectedItem = item;
	}

	ngOnDestroy() {}
}
