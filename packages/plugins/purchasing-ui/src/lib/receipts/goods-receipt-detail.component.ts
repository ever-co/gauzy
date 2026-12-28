import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { NbButtonModule, NbCardModule, NbDialogService } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { combineLatest, EMPTY, merge, Observable, of, Subject } from 'rxjs';
import { catchError, distinctUntilChanged, map, switchMap, tap } from 'rxjs/operators';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { dueDateShown } from '@gauzy/ui-core/common';
import { ToastrService } from '@gauzy/ui-core/core';
import { DateFormatPipe } from '@gauzy/ui-core/shared';
import { GOODS_RECEIPTS_LINK, PURCHASE_ORDERS_LINK } from '../purchasing-ui.constants';
import { canCancelReceipt, plainDecimal, PurchasingView, viewOfLoadError } from '../purchasing-ui.helpers';
import { GoodsReceipt, PurchaseOrder } from '../purchasing-ui.types';
import { PurchasingApiService } from '../services/purchasing-api.service';
import { PurchasingCatalogService } from '../services/purchasing-catalog.service';
import { PurchasingContextService } from '../services/purchasing-context.service';
import {
	PURCHASING_DIALOG_OPTIONS,
	PurchasingActionContext,
	PurchasingActionDialogComponent,
	PurchasingActionResult
} from '../components/purchasing-action-dialog.component';
import { PurchasingLoadStateComponent } from '../components/purchasing-load-state.component';
import { PurchasingMoneyPipe } from '../components/purchasing-money.pipe';
import { PurchasingStatusComponent } from '../components/purchasing-status.component';

/** One goods receipt (`/pages/purchasing/receipts/:id`): what was counted in, and the way to reverse it. */
@Component({
	selector: 'ngx-goods-receipt-detail',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		DateFormatPipe,
		NbButtonModule,
		NbCardModule,
		PurchasingLoadStateComponent,
		PurchasingMoneyPipe,
		PurchasingStatusComponent,
		RouterLink,
		TranslatePipe
	],
	templateUrl: './goods-receipt-detail.component.html',
	styleUrl: '../purchasing-ui.scss'
})
export class GoodsReceiptDetailComponent implements OnInit {
	private readonly api = inject(PurchasingApiService);
	private readonly catalog = inject(PurchasingCatalogService);
	private readonly context = inject(PurchasingContextService);
	private readonly dialogs = inject(NbDialogService);
	private readonly toastr = inject(ToastrService);
	private readonly route = inject(ActivatedRoute);
	private readonly destroyRef = inject(DestroyRef);

	readonly link = GOODS_RECEIPTS_LINK;
	readonly ordersLink = PURCHASE_ORDERS_LINK;
	readonly plain = plainDecimal;
	readonly dayShown = dueDateShown;

	readonly view = signal<PurchasingView>('loading');
	readonly receipt = signal<GoodsReceipt | null>(null);
	/** The order the delivery belongs to, for its number and the currency of the costs. */
	readonly order = signal<PurchaseOrder | null>(null);
	readonly names = signal<ReadonlyMap<ID, string>>(new Map());
	readonly canCancel = computed(() => {
		const receipt = this.receipt();
		return !!receipt && canCancelReceipt(receipt, this.context.can);
	});

	private readonly reload$ = new Subject<void>();

	ngOnInit(): void {
		const id$ = this.route.paramMap.pipe(
			map((params) => params.get('id') as ID),
			distinctUntilChanged()
		);
		combineLatest([this.context.scope$, id$])
			.pipe(
				tap(() => {
					this.receipt.set(null);
					this.order.set(null);
					this.view.set('loading');
				}),
				// Another receipt drops everything that is still on its way for the one before.
				switchMap(([, id]) => merge(of(undefined), this.reload$).pipe(switchMap(() => this.read(id)))),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((show) => show());
	}

	/** Reads the receipt, then its order and the names of its products. */
	private read(id: ID): Observable<() => void> {
		return this.api.receipt(id).pipe(
			catchError((error: unknown) => {
				this.receipt.set(null);
				this.view.set(viewOfLoadError(error));
				return EMPTY;
			}),
			tap((receipt) => {
				this.receipt.set(receipt);
				this.view.set('ready');
			}),
			switchMap((receipt) =>
				merge(
					this.orderOf(receipt).pipe(map((order) => () => this.order.set(order))),
					this.catalog
						.variantNames((receipt.lines ?? []).map((line) => line.variantId))
						.pipe(map((names) => () => this.names.set(names)))
				)
			)
		);
	}

	reload(): void {
		if (!this.receipt()) {
			this.view.set('loading');
		}
		this.reload$.next();
	}

	cancel(): void {
		const receipt = this.receipt();
		if (!receipt) {
			return;
		}
		const context: PurchasingActionContext = {
			text: 'PURCHASING.STEPS.REVERSE',
			confirm: 'PURCHASING.ACTIONS.REVERSE',
			params: { number: receipt.number },
			danger: true,
			field: {
				label: 'PURCHASING.FIELDS.REASON',
				// The API keeps the reason in the receipt's note.
				...(receipt.note ? { hint: 'PURCHASING.STEPS.REASON_REPLACES_NOTE' } : {})
			},
			run: (reason) => this.api.cancelReceipt(receipt.id, reason)
		};
		this.dialogs
			.open(PurchasingActionDialogComponent, { ...PURCHASING_DIALOG_OPTIONS, context: { context } })
			.onClose.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe((result: PurchasingActionResult) => {
				if (result) {
					this.reload();
				}
				if (result === 'done') {
					this.toastr.success('PURCHASING.RECEIPTS.CANCELED', { number: receipt.number });
				}
			});
	}

	/** Read only for whoever may see orders; the receipt is complete without it. */
	private orderOf(receipt: GoodsReceipt): Observable<PurchaseOrder | null> {
		return receipt.purchaseOrderId && this.context.can(PermissionsEnum.PURCHASE_ORDERS_VIEW)
			? this.api.order(receipt.purchaseOrderId).pipe(catchError(() => of(null)))
			: of(null);
	}
}
