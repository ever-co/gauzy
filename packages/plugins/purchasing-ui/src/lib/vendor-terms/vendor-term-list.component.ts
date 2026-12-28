import {
	ChangeDetectionStrategy,
	Component,
	computed,
	DestroyRef,
	inject,
	OnInit,
	signal,
	viewChild
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { NbButtonModule, NbCardModule, NbDialogService, NbIconModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { merge } from 'rxjs';
import { switchMap, tap } from 'rxjs/operators';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { dueDateShown } from '@gauzy/ui-core/common';
import { ToastrService } from '@gauzy/ui-core/core';
import { DateFormatPipe } from '@gauzy/ui-core/shared';
import { VENDOR_TERMS_LINK } from '../purchasing-ui.constants';
import { plainDecimal } from '../purchasing-ui.helpers';
import { PurchasingChoice, VENDOR_TERM_STATUSES, VendorProductTerm } from '../purchasing-ui.types';
import { fillChoices } from '../services/fill-choices';
import { PagedList } from '../services/paged-list';
import { PurchasingApiService, VendorTermFilter } from '../services/purchasing-api.service';
import { PurchasingCatalogService } from '../services/purchasing-catalog.service';
import { PurchasingContextService, PurchasingScope } from '../services/purchasing-context.service';
import {
	PURCHASING_DIALOG_OPTIONS,
	PurchasingActionContext,
	PurchasingActionDialogComponent,
	PurchasingActionResult
} from '../components/purchasing-action-dialog.component';
import { PurchasingLoadStateComponent } from '../components/purchasing-load-state.component';
import { PurchasingMoneyPipe } from '../components/purchasing-money.pipe';
import { PurchasingPagerComponent } from '../components/purchasing-pager.component';
import { PurchasingPickerComponent } from '../components/purchasing-picker.component';
import { PurchasingStatusComponent } from '../components/purchasing-status.component';
import { VendorTermFormComponent } from './vendor-term-form.component';

const NO_FILTER: VendorTermFilter = { vendorId: null, variantId: null, status: null };

/**
 * Purchasing → Vendor terms (`/pages/purchasing/vendor-terms`): what each vendor charges for a product, from which
 * quantity on. A purchase order takes its prices from here.
 */
@Component({
	selector: 'ngx-vendor-term-list',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		DateFormatPipe,
		NbButtonModule,
		NbCardModule,
		NbIconModule,
		NbSelectModule,
		PurchasingLoadStateComponent,
		PurchasingMoneyPipe,
		PurchasingPagerComponent,
		PurchasingPickerComponent,
		PurchasingStatusComponent,
		RouterLink,
		TranslatePipe,
		VendorTermFormComponent
	],
	templateUrl: './vendor-term-list.component.html',
	styleUrl: '../purchasing-ui.scss'
})
export class VendorTermListComponent implements OnInit {
	private readonly api = inject(PurchasingApiService);
	private readonly catalog = inject(PurchasingCatalogService);
	private readonly context = inject(PurchasingContextService);
	private readonly dialogs = inject(NbDialogService);
	private readonly toastr = inject(ToastrService);
	private readonly destroyRef = inject(DestroyRef);

	readonly bulkLink = `${VENDOR_TERMS_LINK}/bulk`;
	readonly statuses = VENDOR_TERM_STATUSES;
	readonly plain = plainDecimal;
	readonly dayShown = dueDateShown;
	readonly canEdit = computed(() => this.context.can(PermissionsEnum.VENDOR_TERMS_EDIT));

	readonly scope = signal<PurchasingScope | null>(null);
	readonly vendors = signal<PurchasingChoice[]>([]);
	readonly currencies = signal<PurchasingChoice[]>([]);
	readonly variants = signal<PurchasingChoice[]>([]);
	readonly names = signal<ReadonlyMap<ID, string>>(new Map());
	/** The open form: a price, `new`, or none. */
	readonly editing = signal<VendorProductTerm | 'new' | null>(null);
	readonly editedTerm = computed(() => {
		const editing = this.editing();
		return editing === 'new' ? null : editing;
	});

	private readonly form = viewChild(VendorTermFormComponent);
	/** While a price is being saved its form stays the open one. */
	readonly isSaving = computed(() => !!this.form()?.busy());

	readonly list = new PagedList<VendorProductTerm, VendorTermFilter>(
		(filter, page) => this.api.terms({ ...filter, organizationId: this.scope()?.organizationId }, page),
		NO_FILTER,
		this.destroyRef
	);

	constructor() {
		toObservable(this.list.rows)
			.pipe(
				switchMap((rows) => this.catalog.variantNames(rows.map((term) => term.variantId))),
				takeUntilDestroyed()
			)
			.subscribe((names) => this.names.set(names));
	}

	ngOnInit(): void {
		this.context.scope$
			.pipe(
				tap((scope) => {
					this.scope.set(scope);
					this.editing.set(null);
					this.vendors.set([]);
					this.variants.set([]);
					this.list.reset();
				}),
				switchMap((scope) =>
					merge(
						fillChoices(this.vendors, this.catalog.vendors(scope)),
						fillChoices(this.currencies, this.catalog.currencies()),
						fillChoices(this.variants, this.catalog.variants(scope))
					)
				),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((show) => show());
	}

	finish(): void {
		this.editing.set(null);
		this.toastr.success('PURCHASING.TERMS.SAVED');
		this.list.reload();
	}

	remove(term: VendorProductTerm): void {
		const context: PurchasingActionContext = {
			text: 'PURCHASING.TERMS.REMOVE_TEXT',
			confirm: 'BUTTONS.REMOVE',
			params: { vendor: term.vendor?.name ?? '', product: this.names().get(term.variantId as ID) ?? '' },
			danger: true,
			run: () => this.api.deleteTerm(term.id)
		};
		this.dialogs
			.open(PurchasingActionDialogComponent, { ...PURCHASING_DIALOG_OPTIONS, context: { context } })
			.onClose.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe((result: PurchasingActionResult) => {
				if (!result) {
					return;
				}
				this.list.reload();
				if (result === 'done') {
					if (this.editedTerm()?.id === term.id) {
						this.editing.set(null);
					}
					this.toastr.success('PURCHASING.TERMS.REMOVED');
				}
			});
	}
}
