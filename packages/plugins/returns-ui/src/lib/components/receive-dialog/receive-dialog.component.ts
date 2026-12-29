import {
	ChangeDetectionStrategy,
	Component,
	computed,
	inject,
	Input,
	OnInit,
	type Signal,
	signal
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbCardModule, NbDialogRef, NbInputModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { Observable } from 'rxjs';
import { ID } from '@gauzy/contracts';
import { Attempt } from '../../common/attempt';
import {
	firstEntry,
	GOODS_OUTCOMES,
	IReceiptEntry,
	outstandingOf,
	receiptOf,
	receiptProblem,
	ReceiptProblem
} from '../../common/receipt';
import {
	INamedOption,
	IOrderItem,
	IOrderReturn,
	IOrderReturnLine,
	IReceiveReturnBody,
	IReturnReceipt
} from '../../models/returns.model';
import { NOTE_MAX_LENGTH } from '../../returns-ui.constants';
import { ReturnsFormatService } from '../../services/returns-format.service';
import { ReturnsLookupService } from '../../services/returns-lookup.service';
import { ReturnsInactiveDirective } from '../shared/returns-inactive.directive';
import { ReturnsProblemComponent } from '../shared/returns-problem.component';

const PROBLEM_KEYS: Readonly<Record<ReceiptProblem, string>> = {
	'not-a-quantity': 'RETURNS.RECEIVE.NOT_A_QUANTITY',
	thousands: 'RETURNS.RECEIVE.THOUSANDS',
	'too-many': 'RETURNS.RECEIVE.TOO_MANY'
};

/**
 * Receives goods of a return: per line how many arrived, and whether they go back to stock, are written off or came
 * damaged. It opens with everything still expected, so a complete delivery takes one press.
 *
 * It follows the return on the page behind it: when somebody else received a part of it meanwhile, the quantities
 * still expected change here too.
 */
@Component({
	selector: 'ngx-receive-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbButtonModule,
		NbCardModule,
		NbInputModule,
		NbSelectModule,
		ReturnsInactiveDirective,
		ReturnsProblemComponent,
		TranslatePipe
	],
	templateUrl: './receive-dialog.component.html',
	styleUrl: './receive-dialog.component.scss'
})
export class ReceiveDialogComponent implements OnInit {
	private readonly ref = inject(NbDialogRef) as NbDialogRef<ReceiveDialogComponent>;
	protected readonly format = inject(ReturnsFormatService);

	@Input() record!: Signal<IOrderReturn | null>;
	/** The name of a line's item, when the person may see the order. */
	@Input() item!: (line: IOrderReturnLine) => IOrderItem | null;
	@Input() submit!: (body: IReceiveReturnBody) => Observable<IReturnReceipt>;
	@Input() done!: (receipt: IReturnReceipt) => void;
	@Input() refused!: (error: unknown) => void;

	protected readonly outcomes = GOODS_OUTCOMES;
	protected readonly noteMaxLength = NOTE_MAX_LENGTH;
	/** The places to choose from; not known yet while they are read. */
	protected readonly warehouses = toSignal<INamedOption[]>(inject(ReturnsLookupService).warehouses());

	private readonly entries = signal<ReadonlyMap<ID, IReceiptEntry>>(new Map());
	private readonly chosenWarehouse = signal<ID | null>(null);
	protected readonly note = signal('');
	protected readonly tried = signal(false);
	protected readonly attempt = new Attempt<IReceiveReturnBody, IReturnReceipt>({
		submit: (body) => this.submit(body),
		done: (receipt) => {
			this.done(receipt);
			this.ref.close();
		},
		refused: (error) => this.refused(error),
		closed: this.ref.onClose
	});

	/** The lines something is still expected of, each with its place on the return. */
	protected readonly expected = computed(() =>
		(this.record()?.lines ?? [])
			.map((line, index) => ({ line, number: index + 1 }))
			.filter(({ line }) => outstandingOf(line) > 0)
	);
	protected readonly warehouseId = computed(() => this.chosenWarehouse() ?? this.record()?.warehouseId ?? null);
	/** Each line may name its own place; the return's or the chosen one is needed for the lines that do not. */
	protected readonly placeMissing = computed(
		() => !this.warehouseId() && this.expected().some(({ line }) => !line.warehouseId)
	);
	/** Nowhere to receive the goods at, and nothing to choose from. */
	protected readonly noPlace = computed(() => this.placeMissing() && this.warehouses()?.length === 0);
	private readonly receipt = computed(() =>
		receiptOf(
			this.expected().map(({ line }) => line),
			this.entries(),
			{ warehouseId: this.warehouseId(), note: this.note() }
		)
	);
	protected readonly nothingArrived = computed(() => this.receipt().lines.length === 0);

	ngOnInit(): void {
		this.entries.set(new Map(this.expected().map(({ line }) => [line.id, firstEntry(line)])));
	}

	protected entry(line: IOrderReturnLine): IReceiptEntry {
		return this.entries().get(line.id) ?? firstEntry(line);
	}

	protected enter(line: IOrderReturnLine, change: Partial<IReceiptEntry>): void {
		this.entries.update((entries) => new Map(entries).set(line.id, { ...this.entry(line), ...change }));
	}

	protected chooseWarehouse(id: ID): void {
		this.chosenWarehouse.set(id);
	}

	protected outstanding(line: IOrderReturnLine): string {
		return this.format.quantity(outstandingOf(line));
	}

	/** Said while typing: more than expected is mostly a slip of the keyboard. */
	protected lineProblemKey(line: IOrderReturnLine): string | null {
		const problem = receiptProblem(line, this.entry(line));
		return problem && PROBLEM_KEYS[problem];
	}

	/** Where a line goes that names a place of its own: the API takes that one before the place of the others. */
	protected ownPlace(line: IOrderReturnLine): { key: string; location?: string } | null {
		if (!line.warehouseId || line.warehouseId === this.warehouseId()) return null;
		const known = this.warehouses()?.find((warehouse) => warehouse.id === line.warehouseId);
		return known
			? { key: 'RETURNS.RECEIVE.OWN_LOCATION', location: known.name }
			: { key: 'RETURNS.RECEIVE.OWN_LOCATION_UNNAMED' };
	}

	protected confirm(): void {
		if (this.attempt.inactive()) return;
		const unanswered = this.attempt.unanswered();
		if (unanswered) {
			this.attempt.send(unanswered);
			return;
		}
		this.tried.set(true);
		const hasProblem = this.expected().some(({ line }) => this.lineProblemKey(line));
		if (hasProblem || this.nothingArrived() || this.placeMissing()) return;
		this.attempt.send(this.receipt());
	}

	protected cancel(): void {
		this.ref.close();
	}
}
