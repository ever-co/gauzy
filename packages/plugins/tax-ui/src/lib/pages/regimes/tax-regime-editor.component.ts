import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NbCheckboxModule, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { TaxEditor } from '../../components/tax-editor';
import { TaxFieldComponent } from '../../components/tax-field.component';
import { TaxFormComponent } from '../../components/tax-form.component';
import { TaxScopeFieldsComponent } from '../../components/tax-scope-fields.component';
import { TaxSelectComponent } from '../../components/tax-select.component';
import { ITaxRegimeDraft, regimeErrors, TaxFieldErrors, TaxRegimeField, zoneIsReachable } from '../../tax-drafts';
import { TAX_LIMITS } from '../../tax-ui.constants';
import { ITaxRate } from '../../tax-ui.models';

/** The form of a tax regime, with the rates it applies. */
@Component({
	selector: 'ngx-tax-regime-editor',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbCheckboxModule,
		NbInputModule,
		TaxFieldComponent,
		TaxFormComponent,
		TaxScopeFieldsComponent,
		TaxSelectComponent,
		TranslatePipe
	],
	templateUrl: './tax-regime-editor.component.html',
	styleUrl: '../../styles/tax-form.scss'
})
export class TaxRegimeEditorComponent extends TaxEditor<ITaxRegimeDraft, TaxRegimeField> {
	protected readonly limits = TAX_LIMITS;

	readonly rates = input<readonly ITaxRate[]>([]);

	protected readonly rateOptions = computed(() =>
		this.rates().map(({ id, name, code }) => ({ value: id, label: code ? `${name} (${code})` : name }))
	);

	/** The chosen rates that apply to every document today and would stop doing so. */
	protected readonly narrowed = computed(() => {
		const chosen = new Set(this.draft().rateIds);
		return this.rates()
			.filter(({ id, regimeMemberships }) => !!id && chosen.has(id) && !regimeMemberships?.length)
			.map(({ name }) => name)
			.join(', ');
	});

	protected readonly unreachable = computed(() =>
		zoneIsReachable(this.draft()) ? null : 'TAX_ENGINE.REGIMES.UNREACHABLE'
	);

	protected check(draft: ITaxRegimeDraft): TaxFieldErrors<TaxRegimeField> {
		return regimeErrors(draft);
	}
}
