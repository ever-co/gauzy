import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NbCheckboxModule, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { TaxEditor } from '../../components/tax-editor';
import { TaxFieldComponent } from '../../components/tax-field.component';
import { TaxFormComponent } from '../../components/tax-form.component';
import { TaxPartsEditorComponent } from '../../components/tax-parts-editor.component';
import { TaxScopeFieldsComponent } from '../../components/tax-scope-fields.component';
import { ITaxOption, TaxSelectComponent } from '../../components/tax-select.component';
import {
	hasIdleShare,
	ITaxRateDraft,
	rateErrors,
	TaxFieldErrors,
	TaxInclusion,
	TaxRateField,
	zoneIsReachable
} from '../../tax-drafts';
import { TAX_LIMITS } from '../../tax-ui.constants';
import { TaxAmountType, TaxDirection } from '../../tax-ui.models';

const AMOUNT_TYPES: ITaxOption<TaxAmountType>[] = [
	{ value: 'PERCENT', labelKey: 'TAX_ENGINE.RATES.PERCENTAGE' },
	{ value: 'FIXED', labelKey: 'TAX_ENGINE.RATES.FIXED' }
];

const INCLUSIONS: ITaxOption<TaxInclusion>[] = [
	{ value: 'REGION', labelKey: 'TAX_ENGINE.RATES.INCLUSION_REGION' },
	{ value: 'INCLUDED', labelKey: 'TAX_ENGINE.RATES.INCLUSION_INCLUDED' },
	{ value: 'EXCLUDED', labelKey: 'TAX_ENGINE.RATES.INCLUSION_EXCLUDED' }
];

/** The document side a rate is for, as the list and the form name it. */
export const TAX_DIRECTIONS: ITaxOption<TaxDirection>[] = [
	{ value: 'SALE', labelKey: 'TAX_ENGINE.DIRECTION.SALE' },
	{ value: 'PURCHASE', labelKey: 'TAX_ENGINE.DIRECTION.PURCHASE' },
	{ value: 'BOTH', labelKey: 'TAX_ENGINE.DIRECTION.BOTH' }
];

/** The form of a tax rate, with the parts it is split into. */
@Component({
	selector: 'ngx-tax-rate-editor',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbCheckboxModule,
		NbInputModule,
		TaxFieldComponent,
		TaxFormComponent,
		TaxPartsEditorComponent,
		TaxScopeFieldsComponent,
		TaxSelectComponent,
		TranslatePipe
	],
	templateUrl: './tax-rate-editor.component.html',
	styleUrl: '../../styles/tax-form.scss'
})
export class TaxRateEditorComponent extends TaxEditor<ITaxRateDraft, TaxRateField> {
	protected readonly limits = TAX_LIMITS;
	protected readonly amountTypes = AMOUNT_TYPES;
	protected readonly directions = TAX_DIRECTIONS;
	protected readonly inclusions = INCLUSIONS;

	readonly categories = input<ReadonlyArray<ITaxOption<unknown>>>([]);
	/** The rate as the API holds it now, which is not `value` after a save that went through only in part. */
	readonly stored = input<ITaxRateDraft | null>(null);

	/** A rate without a place no document asks for is found only as the default one. */
	protected readonly unreachable = computed(() =>
		this.draft().isDefault || zoneIsReachable(this.draft()) ? null : 'TAX_ENGINE.RATES.UNREACHABLE'
	);

	protected readonly idleShare = computed(() =>
		hasIdleShare(this.draft(), this.stored() ?? this.value()) ? 'TAX_ENGINE.PARTS.IDLE_SHARE' : null
	);

	protected check(draft: ITaxRateDraft): TaxFieldErrors<TaxRateField> {
		return rateErrors(draft);
	}
}
