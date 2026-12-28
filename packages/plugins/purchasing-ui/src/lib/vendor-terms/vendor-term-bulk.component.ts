import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { NbButtonModule, NbCardModule, NbIconModule, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { merge, Subject } from 'rxjs';
import { switchMap, takeUntil, tap } from 'rxjs/operators';
import { ID } from '@gauzy/contracts';
import { ToastrService } from '@gauzy/ui-core/core';
import { VENDOR_TERMS_LINK } from '../purchasing-ui.constants';
import { PurchasingError, purchasingError, toDecimal } from '../purchasing-ui.helpers';
import { PurchasingChoice, VendorProductTermInput } from '../purchasing-ui.types';
import { fillChoices } from '../services/fill-choices';
import { PurchasingApiService } from '../services/purchasing-api.service';
import { PurchasingCatalogService } from '../services/purchasing-catalog.service';
import { PurchasingContextService, PurchasingScope } from '../services/purchasing-context.service';
import { PurchasingErrorComponent } from '../components/purchasing-error.component';
import { PurchasingPickerComponent } from '../components/purchasing-picker.component';

/** One price of the vendor as the user types it. */
interface BulkRow {
	key: number;
	variantId: ID | null;
	unitCost: string;
	minQuantity: string;
	leadTimeDays: string;
	code: string;
}

const STARTING_ROWS = 5;

/**
 * Enters the prices of one vendor for many products (`/pages/purchasing/vendor-terms/bulk`). A price that exists for
 * the same product, currency and quantity is updated, so a new price list is entered the same way as the first one.
 */
@Component({
	selector: 'ngx-vendor-term-bulk',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		NbButtonModule,
		NbCardModule,
		NbIconModule,
		NbInputModule,
		PurchasingErrorComponent,
		PurchasingPickerComponent,
		RouterLink,
		TranslatePipe
	],
	templateUrl: './vendor-term-bulk.component.html',
	styleUrl: '../purchasing-ui.scss'
})
export class VendorTermBulkComponent implements OnInit {
	private readonly api = inject(PurchasingApiService);
	private readonly catalog = inject(PurchasingCatalogService);
	private readonly context = inject(PurchasingContextService);
	private readonly toastr = inject(ToastrService);
	private readonly router = inject(Router);
	private readonly destroyRef = inject(DestroyRef);

	readonly link = VENDOR_TERMS_LINK;
	readonly vendors = signal<PurchasingChoice[]>([]);
	readonly currencies = signal<PurchasingChoice[]>([]);
	readonly variants = signal<PurchasingChoice[]>([]);
	readonly choicesFailed = signal(false);

	readonly vendorId = signal<ID | null>(null);
	readonly currency = signal<string | null>(null);
	readonly rows = signal<BulkRow[]>([]);
	readonly busy = signal(false);
	readonly error = signal<PurchasingError | null>(null);
	readonly checked = signal(false);

	readonly filled = computed(() => this.rows().filter((row) => !isBlank(row)));
	/** The rows that repeat the product and the quantity of another one: the later would replace the earlier. */
	readonly repeated = computed(() => {
		const seen = new Map<string, number>();
		const repeated = new Set<number>();
		for (const row of this.filled()) {
			const band = `${row.variantId} ${minQuantityOf(row)}`;
			const first = seen.get(band);
			if (row.variantId && first !== undefined) {
				repeated.add(first).add(row.key);
			}
			seen.set(band, row.key);
		}
		return repeated;
	});
	readonly hasWrongRow = computed(() =>
		this.filled().some(
			(row) => !row.variantId || this.costWrong(row) || this.quantityWrong(row) || this.daysWrong(row)
		)
	);
	readonly isWrong = computed(
		() =>
			!this.vendorId() ||
			!this.currency() ||
			!this.filled().length ||
			this.hasWrongRow() ||
			!!this.repeated().size
	);

	private readonly explain = () => this.choicesFailed.set(true);
	/** The page starts over: the answer to a save of the one before is not for it. */
	private readonly started$ = new Subject<void>();
	private scope?: PurchasingScope;
	private nextKey = 0;
	/** The currency the page chose itself, which another vendor may still replace. */
	private suggestedCurrency: string | null = null;

	ngOnInit(): void {
		this.context.scope$
			.pipe(
				tap((scope) => {
					this.started$.next();
					this.scope = scope;
					this.busy.set(false);
					this.vendorId.set(null);
					this.suggestedCurrency = scope.currency ?? null;
					this.currency.set(this.suggestedCurrency);
					this.vendors.set([]);
					this.variants.set([]);
					this.choicesFailed.set(false);
					this.checked.set(false);
					this.error.set(null);
					this.rows.set(Array.from({ length: STARTING_ROWS }, () => this.emptyRow()));
				}),
				switchMap((scope) =>
					merge(
						fillChoices(this.vendors, this.catalog.vendors(scope), this.explain),
						fillChoices(this.currencies, this.catalog.currencies(), this.explain),
						fillChoices(this.variants, this.catalog.variants(scope), this.explain)
					)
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

	costWrong(row: BulkRow): boolean {
		return toDecimal(row.unitCost) === null;
	}

	quantityWrong(row: BulkRow): boolean {
		return !!row.minQuantity.trim() && toDecimal(row.minQuantity) === null;
	}

	daysWrong(row: BulkRow): boolean {
		return !!row.leadTimeDays.trim() && !/^\d{1,4}$/.test(row.leadTimeDays.trim());
	}

	isMarked(row: BulkRow): boolean {
		return this.checked() && !isBlank(row);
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

	change(key: number, change: Partial<BulkRow>): void {
		this.rows.update((rows) => rows.map((row) => (row.key === key ? { ...row, ...change } : row)));
	}

	save(): void {
		this.checked.set(true);
		if (this.busy() || this.isWrong() || !this.scope) {
			return;
		}
		const terms = this.filled().map((row) => this.toTerm(row, this.scope as PurchasingScope));
		this.busy.set(true);
		this.error.set(null);
		this.api
			.saveTerms(terms)
			.pipe(takeUntil(this.started$), takeUntilDestroyed(this.destroyRef))
			.subscribe({
				next: () => {
					this.toastr.success('PURCHASING.TERMS.BULK_SAVED', { count: terms.length });
					void this.router.navigateByUrl(VENDOR_TERMS_LINK);
				},
				error: (error: unknown) => {
					this.busy.set(false);
					this.error.set(purchasingError(error));
				}
			});
	}

	/** Only what was typed is sent, so an existing price keeps everything this page does not show. */
	private toTerm(row: BulkRow, { organizationId, tenantId }: PurchasingScope): VendorProductTermInput {
		const days = row.leadTimeDays.trim();
		const code = row.code.trim();
		return {
			organizationId,
			...(tenantId ? { tenantId } : {}),
			vendorId: this.vendorId() as ID,
			variantId: row.variantId as ID,
			currency: this.currency() as string,
			unitCost: toDecimal(row.unitCost) as string,
			minQuantity: minQuantityOf(row) as string,
			...(days ? { leadTimeDays: Number(days) } : {}),
			...(code ? { vendorProductCode: code } : {})
		};
	}

	private emptyRow(): BulkRow {
		return { key: this.nextKey++, variantId: null, unitCost: '', minQuantity: '', leadTimeDays: '', code: '' };
	}
}

/** The quantity a price starts at: from the first unit on when nothing was typed. */
function minQuantityOf(row: BulkRow): string | null {
	return toDecimal(row.minQuantity.trim() || '0');
}

function isBlank(row: BulkRow): boolean {
	return !row.variantId && ![row.unitCost, row.minQuantity, row.leadTimeDays, row.code].some((value) => value.trim());
}
