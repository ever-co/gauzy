import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbIconModule, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { TaxPlacesService } from '../services/tax-places.service';
import { ITaxPartDraft, newPart, partErrors, shareTotals } from '../tax-drafts';
import { sumOf } from '../tax-numbers';
import { TAX_LIMITS } from '../tax-ui.constants';
import { TaxAmountType, TaxPartType } from '../tax-ui.models';
import { TaxFieldComponent } from './tax-field.component';
import { ITaxOption, TaxSelectComponent } from './tax-select.component';

const PART_TYPES: ITaxOption<TaxPartType>[] = [
	{ value: 'TAX', labelKey: 'TAX_ENGINE.PARTS.TYPE_TAX' },
	{ value: 'BASE', labelKey: 'TAX_ENGINE.PARTS.TYPE_BASE' }
];

const AMOUNT_TYPES: ITaxOption<TaxAmountType>[] = [
	{ value: 'PERCENT', labelKey: 'TAX_ENGINE.PARTS.SHARE_OF_RATE' },
	{ value: 'FIXED', labelKey: 'TAX_ENGINE.PARTS.AMOUNT_PER_UNIT' }
];

/** The parts a rate is split into, in the order they are applied. The list is written as a whole. */
@Component({
	selector: 'ngx-tax-parts-editor',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbButtonModule,
		NbIconModule,
		NbInputModule,
		TaxFieldComponent,
		TaxSelectComponent,
		TranslatePipe
	],
	templateUrl: './tax-parts-editor.component.html',
	styleUrls: ['../styles/tax-form.scss', './tax-parts-editor.component.scss']
})
export class TaxPartsEditorComponent {
	protected readonly places = inject(TaxPlacesService);
	protected readonly limits = TAX_LIMITS;
	protected readonly partTypes = PART_TYPES;
	protected readonly amountTypes = AMOUNT_TYPES;

	readonly parts = input.required<readonly ITaxPartDraft[]>();
	/** The kind of the rate: a fixed one is split into fixed amounts, so its new parts start as such. */
	readonly amountType = input<TaxAmountType>('PERCENT');
	readonly disabled = input(false);
	/** Whether to show what is wrong with each part. */
	readonly showErrors = input(false);
	/** What is wrong with the list as a whole, as a translation key. */
	readonly error = input<string | null | undefined>(null);
	/** What the list does that nobody expects of it, though the API takes it, as a translation key. */
	readonly warning = input<string | null>(null);
	readonly edit = output<ITaxPartDraft[]>();

	protected readonly totals = computed(() => shareTotals(this.parts()));
	protected readonly partErrors = computed(() =>
		this.parts().map((part) => (this.showErrors() ? partErrors(part) : {}))
	);

	/** A first part carries the whole rate; a later one starts with what the others leave open. */
	add(): void {
		const open = sumOf([100, -this.totals().positive]);
		this.edit.emit([...this.parts(), newPart(open > 0 ? open : null, this.amountType())]);
	}

	change(index: number, change: Partial<ITaxPartDraft>): void {
		this.edit.emit(this.parts().map((part, at) => (at === index ? { ...part, ...change } : part)));
	}

	remove(index: number): void {
		this.edit.emit(this.parts().filter((_, at) => at !== index));
	}

	move(index: number, by: 1 | -1): void {
		const parts = [...this.parts()];
		const [part] = parts.splice(index, 1);
		parts.splice(index + by, 0, part);
		this.edit.emit(parts);
	}
}
