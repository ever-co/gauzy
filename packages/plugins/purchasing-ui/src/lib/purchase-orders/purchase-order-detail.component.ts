import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { NbButtonModule, NbCardModule, NbDialogService, NbIconModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { combineLatest, EMPTY, merge, Observable, of, Subject } from 'rxjs';
import { catchError, distinctUntilChanged, map, switchMap, tap } from 'rxjs/operators';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { dueDateShown } from '@gauzy/ui-core/common';
import { ToastrService } from '@gauzy/ui-core/core';
import { DateFormatPipe } from '@gauzy/ui-core/shared';
import { GOODS_RECEIPTS_LINK, PURCHASE_ORDERS_LINK } from '../purchasing-ui.constants';
import {
	isPositive,
	orderActions,
	plainDecimal,
	PurchasingView,
	remainingOf,
	shareOf,
	sumDecimals,
	viewOfLoadError
} from '../purchasing-ui.helpers';
import { PurchaseOrder, PurchaseOrderFlow, PurchaseOrderLine } from '../purchasing-ui.types';
import { PurchaseOrderStep, PurchasingApiService } from '../services/purchasing-api.service';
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
import { PurchasingStatusComponent } from '../components/purchasing-status.component';
import { ReceiveDialogComponent, ReceiveDialogContext } from '../receipts/receive-dialog.component';

/** The words of each step, under `PURCHASING.STEPS`, and whether it ends the order. */
const STEPS: Record<PurchaseOrderStep, { key: string; asksReason?: boolean; danger?: boolean }> = {
	approve: { key: 'APPROVE' },
	send: { key: 'SEND' },
	acknowledge: { key: 'ACKNOWLEDGE' },
	close: { key: 'CLOSE', asksReason: true },
	cancel: { key: 'CANCEL', asksReason: true, danger: true }
};

/**
 * One purchase order (`/pages/purchasing/purchase-orders/:id`): what was agreed, how much of each line arrived, the
 * receipts and bills written for it, and the steps open to the user in its status.
 */
@Component({
	selector: 'ngx-purchase-order-detail',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		DateFormatPipe,
		NbButtonModule,
		NbCardModule,
		NbIconModule,
		PurchasingLoadStateComponent,
		PurchasingMoneyPipe,
		PurchasingStatusComponent,
		RouterLink,
		TranslatePipe
	],
	templateUrl: './purchase-order-detail.component.html',
	styleUrl: '../purchasing-ui.scss'
})
export class PurchaseOrderDetailComponent implements OnInit {
	private readonly api = inject(PurchasingApiService);
	private readonly catalog = inject(PurchasingCatalogService);
	private readonly context = inject(PurchasingContextService);
	private readonly dialogs = inject(NbDialogService);
	private readonly toastr = inject(ToastrService);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly destroyRef = inject(DestroyRef);

	readonly link = PURCHASE_ORDERS_LINK;
	readonly receiptsLink = GOODS_RECEIPTS_LINK;
	readonly plain = plainDecimal;
	readonly share = shareOf;
	readonly isPositive = isPositive;
	readonly dayShown = dueDateShown;

	readonly view = signal<PurchasingView>('loading');
	readonly order = signal<PurchaseOrder | null>(null);
	readonly flow = signal<PurchaseOrderFlow | null>(null);
	readonly flowFailed = signal(false);
	readonly names = signal<ReadonlyMap<ID, string>>(new Map());

	readonly actions = computed(() => {
		const order = this.order();
		return order ? orderActions(order, this.context.can) : null;
	});
	readonly canSeeReceipts = computed(() => this.context.can(PermissionsEnum.GOODS_RECEIPTS_VIEW));
	/** Whether anything of a line was lost on the way, so the columns that would only hold zeros stay away. */
	readonly hasDamage = computed(() => !!this.order()?.lines?.some((line) => isPositive(line.damagedQuantity)));

	private scope?: PurchasingScope;
	private readonly reload$ = new Subject<void>();

	ngOnInit(): void {
		const id$ = this.route.paramMap.pipe(
			map((params) => params.get('id') as ID),
			distinctUntilChanged()
		);
		combineLatest([this.context.scope$, id$])
			.pipe(
				tap(([scope]) => {
					this.scope = scope;
					this.order.set(null);
					this.flow.set(null);
					this.flowFailed.set(false);
					this.view.set('loading');
				}),
				// Another order drops everything that is still on its way for the one before.
				switchMap(([, id]) => merge(of(undefined), this.reload$).pipe(switchMap(() => this.read(id)))),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((show) => show());
	}

	/** Reads the order, then what was written for it and the names of its products. */
	private read(id: ID): Observable<() => void> {
		return this.api.order(id).pipe(
			catchError((error: unknown) => {
				this.order.set(null);
				this.view.set(viewOfLoadError(error));
				return EMPTY;
			}),
			tap((order) => {
				this.order.set(order);
				this.view.set('ready');
			}),
			switchMap((order) =>
				merge(
					this.api.orderFlow(order.id).pipe(
						map((flow) => () => {
							this.flow.set(flow);
							this.flowFailed.set(false);
						}),
						// The order itself is still worth reading.
						catchError(() =>
							of(() => {
								this.flow.set(null);
								this.flowFailed.set(true);
							})
						)
					),
					this.catalog
						.variantNames((order.lines ?? []).map((line) => line.variantId))
						.pipe(map((names) => () => this.names.set(names)))
				)
			)
		);
	}

	reload(): void {
		if (!this.order()) {
			this.view.set('loading');
		}
		this.reload$.next();
	}

	/** What a line still waits for. Nothing once the order ended: the rest was given up. */
	open(line: PurchaseOrderLine): string {
		const status = this.order()?.status;
		if (status === 'CLOSED' || status === 'CANCELED') {
			return '0';
		}
		const fromFlow = this.flow()?.lines.find((entry) => entry.purchaseOrderLineId === line.id);
		return fromFlow
			? plainDecimal(fromFlow.openQuantity)
			: remainingOf(line.quantity, line.receivedQuantity, line.damagedQuantity);
	}

	/** The units a receipt or a bill of the order holds, over its lines. */
	units(lines: { quantity: string }[]): string {
		return sumDecimals(lines.map((line) => line.quantity));
	}

	damagedUnits(lines: { damagedQuantity: string }[]): string {
		return sumDecimals(lines.map((line) => line.damagedQuantity));
	}

	take(step: PurchaseOrderStep): void {
		const order = this.order();
		if (!order) {
			return;
		}
		const { key, asksReason, danger } = STEPS[step];
		this.ask({
			text: `PURCHASING.STEPS.${key}`,
			confirm: `PURCHASING.ACTIONS.${key}`,
			params: { number: order.number },
			danger,
			...(asksReason
				? {
						field: {
							label: 'PURCHASING.FIELDS.REASON',
							// The API keeps the reason in the order's note.
							...(order.note ? { hint: 'PURCHASING.STEPS.REASON_REPLACES_NOTE' } : {})
						}
					}
				: {}),
			run: (text) => this.api.stepOrder(order.id, order.version, step, text)
		}).subscribe(() => {
			this.toastr.success('PURCHASING.ORDERS.SAVED', { number: order.number });
			this.reload();
		});
	}

	remove(): void {
		const order = this.order();
		if (!order) {
			return;
		}
		this.ask({
			text: 'PURCHASING.STEPS.DELETE',
			confirm: 'BUTTONS.DELETE',
			params: { number: order.number },
			danger: true,
			run: () => this.api.deleteOrder(order.id)
		}).subscribe(() => {
			this.toastr.success('PURCHASING.ORDERS.DELETED', { number: order.number });
			void this.router.navigateByUrl(PURCHASE_ORDERS_LINK);
		});
	}

	receive(): void {
		const order = this.order();
		if (!order || !this.scope) {
			return;
		}
		const context: ReceiveDialogContext = { order, names: this.names, scope: this.scope };
		this.dialogs
			.open(ReceiveDialogComponent, { ...PURCHASING_DIALOG_OPTIONS, context: { context } })
			.onClose.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe((result: PurchasingActionResult) => {
				if (result) {
					this.reload();
				}
				if (result === 'done') {
					this.toastr.success('PURCHASING.RECEIVE.DONE', { number: order.number });
				}
			});
	}

	/** Opens the confirmation; emits once the step was taken. A refused step shows the order as it is now. */
	private ask(context: PurchasingActionContext) {
		return this.dialogs
			.open(PurchasingActionDialogComponent, { ...PURCHASING_DIALOG_OPTIONS, context: { context } })
			.onClose.pipe(
				takeUntilDestroyed(this.destroyRef),
				switchMap((result: PurchasingActionResult) => {
					if (result === 'refused') {
						this.reload();
					}
					return result === 'done' ? of(undefined) : EMPTY;
				})
			);
	}
}
