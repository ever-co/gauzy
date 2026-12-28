import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { NbButtonModule, NbCardModule, NbIconModule, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { combineLatest, EMPTY, merge, Observable, of, Subject } from 'rxjs';
import { catchError, distinctUntilChanged, map, startWith, switchMap, takeUntil, tap } from 'rxjs/operators';
import { ID } from '@gauzy/contracts';
import { dueDateShown } from '@gauzy/ui-core/common';
import { ToastrService } from '@gauzy/ui-core/core';
import { DateFormatPipe } from '@gauzy/ui-core/shared';
import { PURCHASE_ORDERS_LINK } from '../purchasing-ui.constants';
import {
	fractionToPercent,
	isPositive,
	isPricedByApi,
	percentToFraction,
	plainDecimal,
	PurchasingError,
	purchasingError,
	PurchasingView,
	sameDecimal,
	toDecimal,
	viewOfLoadError,
	WriteAttempt
} from '../purchasing-ui.helpers';
import {
	PurchaseOrder,
	PurchaseOrderEditInput,
	PurchaseOrderLine,
	PurchaseOrderLineInput,
	PurchasingChoice
} from '../purchasing-ui.types';
import { fillChoices } from '../services/fill-choices';
import { PurchasingApiService } from '../services/purchasing-api.service';
import { PurchasingCatalogService } from '../services/purchasing-catalog.service';
import { PurchasingContextService, PurchasingScope } from '../services/purchasing-context.service';
import { PurchasingErrorComponent } from '../components/purchasing-error.component';
import { PurchasingLoadStateComponent } from '../components/purchasing-load-state.component';
import { PurchasingPickerComponent } from '../components/purchasing-picker.component';

/** One line as the user types it. Numbers are kept as typed until they are sent. */
interface LineRow {
	/** Names the row on the page; a line has no id of its own until it is saved. */
	key: number;
	variantId: ID | null;
	quantity: string;
	unitCost: string;
	discount: string;
	taxPercent: string;
	note: string;
	/** The saved line the row started from, as long as it still names the same product. */
	original?: PurchaseOrderLine;
}

/** What is wrong with a row, by field. */
interface LineProblems {
	variant: boolean;
	duplicate: boolean;
	quantity: boolean;
	unitCost: boolean;
	discount: boolean;
	tax: boolean;
}

const VENDOR_REFERENCE_LENGTH = 64;

/**
 * Raises a purchase order (`/pages/purchasing/purchase-orders/new`) or changes a draft one (`…/:id/edit`). Prices left
 * empty are filled in by the API, from the vendor's terms and then from the product's cost price; the totals are the
 * API's as well.
 */
@Component({
	selector: 'ngx-purchase-order-form',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		DateFormatPipe,
		NbButtonModule,
		NbCardModule,
		NbIconModule,
		NbInputModule,
		PurchasingErrorComponent,
		PurchasingLoadStateComponent,
		PurchasingPickerComponent,
		RouterLink,
		TranslatePipe
	],
	templateUrl: './purchase-order-form.component.html',
	styleUrl: '../purchasing-ui.scss'
})
export class PurchaseOrderFormComponent implements OnInit {
	private readonly api = inject(PurchasingApiService);
	private readonly catalog = inject(PurchasingCatalogService);
	private readonly context = inject(PurchasingContextService);
	private readonly toastr = inject(ToastrService);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly destroyRef = inject(DestroyRef);

	readonly link = PURCHASE_ORDERS_LINK;
	readonly vendorReferenceLength = VENDOR_REFERENCE_LENGTH;
	readonly dayShown = dueDateShown;

	readonly vendors = signal<PurchasingChoice[]>([]);
	readonly warehouses = signal<PurchasingChoice[]>([]);
	readonly currencies = signal<PurchasingChoice[]>([]);
	readonly variants = signal<PurchasingChoice[]>([]);
	readonly names = signal<ReadonlyMap<ID, string>>(new Map());
	/** Whether a list the form needs could not be read, so an empty picker is explained. */
	readonly choicesFailed = signal(false);

	readonly view = signal<PurchasingView>('loading');
	/** The draft being changed; null while a new order is written. */
	readonly order = signal<PurchaseOrder | null>(null);

	readonly vendorId = signal<ID | null>(null);
	readonly warehouseId = signal<ID | null>(null);
	readonly currency = signal<string | null>(null);
	readonly vendorReference = signal('');
	readonly paymentDays = signal('');
	readonly expectedAt = signal('');
	readonly shipping = signal('');
	readonly note = signal('');
	readonly rows = signal<LineRow[]>([]);

	readonly busy = signal(false);
	readonly error = signal<PurchasingError | null>(null);
	/** Whether the user tried to save: only then a field is marked as wrong. */
	readonly checked = signal(false);

	readonly isClosed = computed(() => !!this.order() && this.order()?.status !== 'DRAFT');
	private readonly filled = computed(() => this.rows().filter((row) => !isBlank(row)));
	readonly problems = computed(() => {
		const uses = new Map<ID, number>();
		for (const { variantId } of this.filled()) {
			if (variantId) {
				uses.set(variantId, (uses.get(variantId) ?? 0) + 1);
			}
		}
		// Lines that are not sent are not judged: the API wrote them.
		const rows = this.linesChanged() ? this.filled() : [];
		return new Map(rows.map((row) => [row.key, problemsOf(row, uses)] as const));
	});
	readonly paymentDaysWrong = computed(() => {
		const days = this.paymentDays().trim();
		// The API does not take a payment term back once an order has one.
		return days ? !/^\d{1,4}$/.test(days) : typeof this.order()?.paymentTermsDaysSnapshot === 'number';
	});
	readonly shippingWrong = computed(() => !!this.shipping().trim() && toDecimal(this.shipping()) === null);
	readonly hasDuplicate = computed(() => [...this.problems().values()].some((problems) => problems.duplicate));
	readonly hasLineProblem = computed(() =>
		[...this.problems().values()].some((problems) =>
			Object.entries(problems).some(([field, isWrong]) => isWrong && field !== 'duplicate')
		)
	);
	readonly isWrong = computed(
		() =>
			!this.vendorId() ||
			!this.warehouseId() ||
			!this.currency() ||
			!this.filled().length ||
			this.hasDuplicate() ||
			this.hasLineProblem() ||
			this.paymentDaysWrong() ||
			this.shippingWrong()
	);
	readonly hasNoLine = computed(() => !this.filled().length);
	readonly linesChanged = computed(() => !this.order() || describe(this.filled()) !== this.savedLines);
	/** Whether saving the lines drops dates that were set on single ones: the API takes none back. */
	readonly dropsLineDates = computed(
		() => this.linesChanged() && !!this.order()?.lines?.some((line) => line.expectedAt)
	);

	readonly retry$ = new Subject<void>();
	/** The form starts over: the answer to a save of the one before is not for it. */
	private readonly started$ = new Subject<void>();
	private scope?: PurchasingScope;
	private savedLines = '';
	private nextKey = 0;
	/** The currency the form chose itself, which another vendor may still replace. */
	private suggestedCurrency: string | null = null;
	private attempt = new WriteAttempt();

	ngOnInit(): void {
		const id$ = this.route.paramMap.pipe(
			map((params) => params.get('id') as ID | null),
			distinctUntilChanged()
		);
		combineLatest([this.context.scope$, id$, this.retry$.pipe(startWith(undefined))])
			.pipe(
				tap(([scope]) => this.start(scope)),
				switchMap(([scope, id]) =>
					merge(this.loadChoices(scope), id ? this.loadOrder(id) : of(() => this.startNew()))
				),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((show) => show());
	}

	pickVendor(vendorId: ID | null): void {
		this.vendorId.set(vendorId);
		if (!this.currency() || this.currency() === this.suggestedCurrency) {
			const vendor = this.vendors().find((choice) => choice.value === vendorId);
			this.suggestedCurrency = vendor?.currency ?? this.scope?.currency ?? null;
			this.currency.set(this.suggestedCurrency);
		}
	}

	addRow(): void {
		this.rows.update((rows) => [...rows, this.emptyRow()]);
	}

	removeRow(key: number): void {
		this.rows.update((rows) => rows.filter((row) => row.key !== key));
		if (!this.rows().length) {
			this.addRow();
		}
	}

	change(key: number, change: Partial<LineRow>): void {
		this.rows.update((rows) => rows.map((row) => (row.key === key ? { ...row, ...change } : row)));
	}

	/**
	 * Another product is another line: the unit, the cost and the discount of the one before say nothing about it. What
	 * was typed before a product was chosen at all is kept.
	 */
	pickVariant(key: number, variantId: ID | null): void {
		const isReplaced = this.rows().some((row) => row.key === key && row.variantId);
		this.change(key, {
			variantId,
			original: undefined,
			...(isReplaced ? { unitCost: '', discount: '' } : {})
		});
	}

	/** What the API charged for a line it priced itself, shown where the user may state another price. */
	costHint(row: LineRow): string {
		return row.original && isPricedByApi(row.original) ? plainDecimal(row.original.unitCost) : '';
	}

	/**
	 * What an empty discount stands for: none on a line with a price of its own, otherwise the one the API worked out
	 * for this very quantity.
	 */
	discountHint(row: LineRow): string {
		if (row.unitCost.trim()) {
			return '0';
		}
		const line = row.original;
		return line && isDiscountFound(line) && sameDecimal(row.quantity, line.quantity)
			? plainDecimal(line.discountTotal)
			: '';
	}

	save(): void {
		this.checked.set(true);
		if (this.busy() || this.isClosed() || this.isWrong() || !this.scope) {
			return;
		}
		const order = this.order();
		if (order && !this.linesChanged() && !Object.keys(this.headerChanges(order)).length) {
			// Nothing was changed: saving would only withdraw an approval.
			this.leave(order.id);
			return;
		}
		this.busy.set(true);
		this.error.set(null);
		(order ? this.update(order) : this.create(this.scope))
			.pipe(takeUntil(this.started$), takeUntilDestroyed(this.destroyRef))
			.subscribe({
				next: (saved) => {
					this.toastr.success(order ? 'PURCHASING.ORDERS.SAVED' : 'PURCHASING.ORDERS.CREATED', {
						number: saved.number
					});
					this.leave(saved.id);
				},
				error: (error: unknown) => {
					this.attempt.failed(error);
					this.busy.set(false);
					this.error.set(purchasingError(error));
				}
			});
	}

	private leave(id: ID): void {
		void this.router.navigate([PURCHASE_ORDERS_LINK, id]);
	}

	private create({ organizationId, tenantId }: PurchasingScope): Observable<PurchaseOrder> {
		const input = {
			organizationId,
			...(tenantId ? { tenantId } : {}),
			vendorId: this.vendorId() as ID,
			warehouseId: this.warehouseId() as ID,
			currency: this.currency() as string,
			...(this.vendorReference().trim() ? { vendorReference: this.vendorReference().trim() } : {}),
			...(this.paymentDays().trim() ? { paymentTermsDaysSnapshot: Number(this.paymentDays()) } : {}),
			...(this.expectedAt() ? { expectedAt: this.expectedAt() } : {}),
			...(this.shipping().trim() ? { shippingTotal: toDecimal(this.shipping()) as string } : {}),
			...(this.note().trim() ? { note: this.note().trim() } : {}),
			lines: this.filled().map(toLineInput)
		};
		return this.api.createOrder(input, this.attempt.keyFor(input));
	}

	private update(order: PurchaseOrder): Observable<PurchaseOrder> {
		return this.api.updateOrder(order.id, order.version, {
			...this.headerChanges(order),
			// The API replaces every line by the ones it is sent, so they are sent only when one of them changed.
			...(this.linesChanged() ? { lines: this.filled().map(toLineInput) } : {})
		});
	}

	private headerChanges(order: PurchaseOrder): PurchaseOrderEditInput {
		const vendorReference = this.vendorReference().trim();
		const note = this.note().trim();
		const days = Number(this.paymentDays());
		return {
			...(vendorReference !== (order.vendorReference ?? '').trim() ? { vendorReference } : {}),
			...(this.paymentDays().trim() && days !== order.paymentTermsDaysSnapshot
				? { paymentTermsDaysSnapshot: days }
				: {}),
			...(!sameDecimal(this.shipping(), order.shippingTotal)
				? { shippingTotal: toDecimal(this.shipping() || '0') as string }
				: {}),
			...(note !== (order.note ?? '').trim() ? { note } : {})
		};
	}

	/** Forgets the page before: another organization, or another order. */
	private start(scope: PurchasingScope): void {
		this.started$.next();
		this.scope = scope;
		this.busy.set(false);
		this.view.set('loading');
		this.order.set(null);
		this.error.set(null);
		this.checked.set(false);
		this.choicesFailed.set(false);
		this.attempt = new WriteAttempt();
		for (const choices of [this.vendors, this.warehouses, this.variants]) {
			choices.set([]);
		}
	}

	private startNew(): void {
		this.vendorId.set(null);
		this.warehouseId.set(null);
		this.suggestedCurrency = this.scope?.currency ?? null;
		this.currency.set(this.suggestedCurrency);
		for (const field of [this.vendorReference, this.paymentDays, this.expectedAt, this.shipping, this.note]) {
			field.set('');
		}
		this.rows.set([this.emptyRow()]);
		this.view.set('ready');
	}

	private loadOrder(id: ID): Observable<() => void> {
		return this.api.order(id).pipe(
			switchMap((order) =>
				merge(
					of(() => this.show(order)),
					this.catalog
						.variantNames((order.lines ?? []).map((line) => line.variantId))
						.pipe(map((names) => () => this.names.set(names)))
				)
			),
			catchError((error: unknown) => {
				this.view.set(viewOfLoadError(error));
				return EMPTY;
			})
		);
	}

	private show(order: PurchaseOrder): void {
		this.vendorId.set(order.vendorId ?? null);
		this.warehouseId.set(order.warehouseId ?? null);
		this.currency.set(order.currency);
		this.vendorReference.set(order.vendorReference ?? '');
		this.paymentDays.set(
			typeof order.paymentTermsDaysSnapshot === 'number' ? String(order.paymentTermsDaysSnapshot) : ''
		);
		this.shipping.set(isPositive(order.shippingTotal) ? plainDecimal(order.shippingTotal) : '');
		this.note.set(order.note ?? '');
		this.rows.set((order.lines ?? []).map((line) => this.rowOf(line)));
		this.savedLines = describe(this.rows());
		this.order.set(order);
		this.view.set('ready');
	}

	private rowOf(line: PurchaseOrderLine): LineRow {
		return {
			key: this.nextKey++,
			variantId: line.variantId ?? null,
			quantity: plainDecimal(line.quantity),
			// A price or a discount the API found is left for it to find again; one a person stated is kept.
			unitCost: isPricedByApi(line) ? '' : plainDecimal(line.unitCost),
			discount: discountOf(line),
			taxPercent: isPositive(line.taxRate) ? fractionToPercent(line.taxRate) : '',
			note: line.note ?? '',
			original: line
		};
	}

	private emptyRow(): LineRow {
		return {
			key: this.nextKey++,
			variantId: null,
			quantity: '',
			unitCost: '',
			discount: '',
			taxPercent: '',
			note: ''
		};
	}

	/** The pickers fill one by one; one that cannot be read leaves the others usable. */
	private loadChoices(scope: PurchasingScope): Observable<() => void> {
		const explain = () => this.choicesFailed.set(true);
		return merge(
			fillChoices(this.vendors, this.catalog.vendors(scope), explain),
			fillChoices(this.warehouses, this.catalog.warehouses(scope), explain),
			fillChoices(this.currencies, this.catalog.currencies(), explain),
			fillChoices(this.variants, this.catalog.variants(scope), explain)
		);
	}
}

/** A row nothing was typed into: left where it is, and not sent. */
function isBlank(row: LineRow): boolean {
	return (
		!row.variantId &&
		![row.quantity, row.unitCost, row.discount, row.taxPercent, row.note].some((value) => value.trim())
	);
}

function problemsOf(row: LineRow, uses: ReadonlyMap<ID, number>): LineProblems {
	return {
		variant: !row.variantId,
		duplicate: !!row.variantId && (uses.get(row.variantId) ?? 0) > 1,
		quantity: !isPositive(row.quantity),
		unitCost: !!row.unitCost.trim() && toDecimal(row.unitCost) === null,
		discount: !!row.discount.trim() && toDecimal(row.discount) === null,
		tax: !!row.taxPercent.trim() && percentToFraction(row.taxPercent) === null
	};
}

/** Whether the API worked the discount of a line out. A line that does not tell counts as stated: it is shown. */
function isDiscountFound(line: PurchaseOrderLine): boolean {
	return line.metadata?.pricing?.discountStated === false;
}

/** The discount a person stated; none at all (`0`) is one as well, because an empty field asks the vendor's terms. */
function discountOf(line: PurchaseOrderLine): string {
	const isStated = line.metadata?.pricing?.discountStated || isPositive(line.discountTotal);
	return isStated && !isDiscountFound(line) ? plainDecimal(line.discountTotal) : '';
}

/** Two sets of rows that would be saved as the same lines read the same. */
function describe(rows: LineRow[]): string {
	return JSON.stringify(rows.map((row) => [row.original?.id ?? null, toLineInput(row)]));
}

function toLineInput(row: LineRow): PurchaseOrderLineInput {
	const note = row.note.trim();
	const factor = row.original?.conversionFactor;
	return {
		variantId: row.variantId as ID,
		quantity: toDecimal(row.quantity) ?? row.quantity,
		// The unit an order line was written in is kept with it; this form does not offer units.
		...(row.original?.unitId
			? { unitId: row.original.unitId, ...(factor ? { conversionFactor: factor } : {}) }
			: {}),
		...(row.unitCost.trim() ? { unitCost: toDecimal(row.unitCost) ?? row.unitCost } : {}),
		...(row.discount.trim() ? { discountTotal: toDecimal(row.discount) ?? row.discount } : {}),
		...(row.taxPercent.trim() ? { taxRate: percentToFraction(row.taxPercent) ?? row.taxPercent } : {}),
		...(note ? { note } : {})
	};
}
