import {
	ChangeDetectionStrategy,
	Component,
	computed,
	effect,
	inject,
	input,
	output,
	signal,
	untracked
} from '@angular/core';
import { NbButtonModule, NbInputModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { ID } from '@gauzy/contracts';
import { PurchasingError, purchasingError } from '../purchasing-ui.helpers';
import { PurchasingChoice, VENDOR_TERM_STATUSES, VendorProductTerm } from '../purchasing-ui.types';
import { PurchasingApiService } from '../services/purchasing-api.service';
import { PurchasingScope } from '../services/purchasing-context.service';
import { PurchasingErrorComponent } from '../components/purchasing-error.component';
import { PurchasingPickerComponent } from '../components/purchasing-picker.component';
import { changedTermInput, emptyTerm, newTermInput, termProblems, TermValues, valuesOf } from './vendor-term-values';

/** Writes one vendor price: a new one, or a change of an existing one. */
@Component({
	selector: 'ngx-vendor-term-form',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		NbButtonModule,
		NbInputModule,
		NbSelectModule,
		PurchasingErrorComponent,
		PurchasingPickerComponent,
		TranslatePipe
	],
	templateUrl: './vendor-term-form.component.html',
	styleUrl: '../purchasing-ui.scss'
})
export class VendorTermFormComponent {
	private readonly api = inject(PurchasingApiService);

	/** The price to change; null writes a new one. */
	readonly term = input<VendorProductTerm | null>(null);
	readonly scope = input.required<PurchasingScope>();
	readonly vendors = input<PurchasingChoice[]>([]);
	readonly currencies = input<PurchasingChoice[]>([]);
	readonly variants = input<PurchasingChoice[]>([]);
	readonly productName = input<string>('');
	readonly saved = output<void>();
	readonly dismissed = output<void>();

	readonly statuses = VENDOR_TERM_STATUSES;
	readonly values = signal<TermValues>(emptyTerm());
	readonly busy = signal(false);
	readonly error = signal<PurchasingError | null>(null);
	readonly checked = signal(false);
	readonly problems = computed(() => termProblems(this.values()));

	constructor() {
		effect(() => {
			const term = this.term();
			const { currency } = this.scope();
			untracked(() => {
				this.values.set(term ? valuesOf(term) : { ...emptyTerm(), currency: currency ?? null });
				this.checked.set(false);
				this.error.set(null);
			});
		});
	}

	change(change: Partial<TermValues>): void {
		this.values.update((values) => ({ ...values, ...change }));
	}

	pickVendor(vendorId: ID | null): void {
		const currency = this.vendors().find((vendor) => vendor.value === vendorId)?.currency;
		this.change({ vendorId, ...(currency ? { currency } : {}) });
	}

	save(): void {
		this.checked.set(true);
		if (this.busy() || this.problems().size) {
			return;
		}
		const term = this.term();
		const { organizationId, tenantId } = this.scope();
		this.busy.set(true);
		this.error.set(null);
		const request = term
			? this.api.updateTerm(term.id, changedTermInput(this.values()))
			: this.api.createTerm({
					organizationId,
					...(tenantId ? { tenantId } : {}),
					...newTermInput(this.values())
				});
		request.subscribe({
			next: () => {
				this.busy.set(false);
				this.saved.emit();
			},
			error: (error: unknown) => {
				this.busy.set(false);
				this.error.set(purchasingError(error));
			}
		});
	}
}
