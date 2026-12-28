import { ChangeDetectionStrategy, Component, computed, inject, OnInit, Signal, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbCardModule, NbDialogRef, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { ID } from '@gauzy/contracts';
import {
	isPositive,
	newIdempotencyKey,
	plainDecimal,
	PurchasingError,
	purchasingError,
	remainingOf,
	toDecimal
} from '../purchasing-ui.helpers';
import { PurchaseOrder, ReceiptLineInput, ReceivePurchaseOrderInput } from '../purchasing-ui.types';
import { PurchasingApiService } from '../services/purchasing-api.service';
import { PurchasingScope } from '../services/purchasing-context.service';
import { focusFirstField } from '../components/focus-first-field';
import { PurchasingActionResult } from '../components/purchasing-action-dialog.component';
import { PurchasingErrorComponent } from '../components/purchasing-error.component';

export interface ReceiveDialogContext {
	order: PurchaseOrder;
	/** The names of the order's variants, which may still be on their way. */
	names: Signal<ReadonlyMap<ID, string>>;
	scope: PurchasingScope;
}

/** One line of the order as the user counts it in. Quantities are kept as typed. */
interface ReceiveRow {
	lineId: ID;
	variantId?: ID;
	ordered: string;
	open: string;
	quantity: string;
	damaged: string;
	batchNumber: string;
	expiresAt: string;
}

/**
 * Records what arrived for an order. Every line that still waits for goods starts with the quantity it waits for; the
 * user corrects what came short, broken or not at all.
 */
@Component({
	selector: 'ngx-purchasing-receive-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { '(document:keyup.escape)': 'dismiss()' },
	imports: [FormsModule, NbButtonModule, NbCardModule, NbInputModule, PurchasingErrorComponent, TranslatePipe],
	templateUrl: './receive-dialog.component.html',
	styleUrl: '../purchasing-ui.scss'
})
export class ReceiveDialogComponent implements OnInit {
	private readonly api = inject(PurchasingApiService);
	private readonly ref = inject<NbDialogRef<ReceiveDialogComponent>>(NbDialogRef);

	/** Set by `NbDialogService.open(…, { context })`. */
	context!: ReceiveDialogContext;

	readonly rows = signal<ReceiveRow[]>([]);
	readonly note = signal('');
	readonly busy = signal(false);
	readonly error = signal<PurchasingError | null>(null);
	/** Whether the user tried to save: only then a field is marked as wrong. */
	readonly checked = signal(false);

	readonly isWrong = (value: string): boolean => toDecimal(value || '0') === null;
	readonly hasWrong = computed(() =>
		this.rows().some((row) => this.isWrong(row.quantity) || this.isWrong(row.damaged))
	);
	readonly hasNone = computed(() => !this.rows().some((row) => isPositive(row.quantity) || isPositive(row.damaged)));

	/** The last body sent and its key: the same delivery sent again is written once, a corrected one is a new one. */
	private attempt?: { body: string; key: string };

	constructor() {
		focusFirstField();
	}

	ngOnInit(): void {
		this.rows.set(
			(this.context.order.lines ?? [])
				.map((line) => ({
					lineId: line.id,
					variantId: line.variantId,
					ordered: plainDecimal(line.quantity),
					open: remainingOf(line.quantity, line.receivedQuantity, line.damagedQuantity)
				}))
				.map((row) => ({ ...row, quantity: row.open, damaged: '0', batchNumber: '', expiresAt: '' }))
		);
	}

	change(lineId: ID, change: Partial<ReceiveRow>): void {
		this.rows.update((rows) => rows.map((row) => (row.lineId === lineId ? { ...row, ...change } : row)));
	}

	save(): void {
		this.checked.set(true);
		if (this.busy() || this.hasWrong() || this.hasNone()) {
			return;
		}
		const { order } = this.context;
		const input = this.input();
		const body = JSON.stringify(input);
		if (this.attempt?.body !== body) {
			this.attempt = { body, key: newIdempotencyKey() };
		}
		this.busy.set(true);
		this.error.set(null);
		this.api.receiveOrder(order.id, order.version, input, this.attempt.key).subscribe({
			next: () => this.ref.close('done' satisfies PurchasingActionResult),
			error: (error: unknown) => {
				this.busy.set(false);
				this.error.set(purchasingError(error));
			}
		});
	}

	dismiss(): void {
		if (this.busy()) {
			return;
		}
		this.ref.close((this.error() ? 'refused' : undefined) satisfies PurchasingActionResult);
	}

	/** Lines nothing arrived for are left out; quantities go as exact decimal strings. */
	private input(): ReceivePurchaseOrderInput {
		const { organizationId, tenantId } = this.context.scope;
		const note = this.note().trim();
		const lines = this.rows()
			.filter((row) => isPositive(row.quantity) || isPositive(row.damaged))
			.map((row): ReceiptLineInput => {
				const batchNumber = row.batchNumber.trim();
				return {
					purchaseOrderLineId: row.lineId,
					quantity: toDecimal(row.quantity || '0') as string,
					...(isPositive(row.damaged) ? { damagedQuantity: toDecimal(row.damaged) as string } : {}),
					...(batchNumber ? { batchNumber } : {}),
					...(row.expiresAt ? { expiresAt: row.expiresAt } : {})
				};
			});
		return { organizationId, ...(tenantId ? { tenantId } : {}), ...(note ? { note } : {}), lines };
	}
}
