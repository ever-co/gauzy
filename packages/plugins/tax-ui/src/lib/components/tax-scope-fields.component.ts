import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ID } from '@gauzy/contracts';
import { NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { TaxPlacesService } from '../services/tax-places.service';
import { ITaxWindowDraft, ITaxZoneDraft, TaxFieldErrors } from '../tax-drafts';
import { TAX_LIMITS } from '../tax-ui.constants';
import { TaxFieldComponent } from './tax-field.component';
import { TaxSelectComponent } from './tax-select.component';

/** Where and when a rate or a regime applies: country, province, postal code pattern, and the dates. */
@Component({
	selector: 'ngx-tax-scope-fields',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [FormsModule, NbInputModule, TaxFieldComponent, TaxSelectComponent, TranslatePipe],
	template: `
		<fieldset class="section">
			<legend class="section-title">{{ 'TAX_ENGINE.ZONE.TITLE' | translate }}</legend>
			<div class="grid">
				<ngx-tax-field label="TAX_ENGINE.ZONE.COUNTRY" [controlId]="prefix() + '-country'">
					<ngx-tax-select
						data-test="country"
						placeholder="TAX_ENGINE.ZONE.NOT_SET"
						[controlId]="prefix() + '-country'"
						[options]="places.countries()"
						[value]="value().countryCode"
						[clearable]="true"
						[searchable]="true"
						[disabled]="disabled()"
						(choose)="edit.emit({ countryCode: $event ?? null })"
					></ngx-tax-select>
				</ngx-tax-field>
				<ngx-tax-field
					label="TAX_ENGINE.ZONE.PROVINCE"
					hint="TAX_ENGINE.ZONE.PROVINCE_HINT"
					[controlId]="prefix() + '-province'"
				>
					<input
						nbInput
						fullWidth
						fieldSize="small"
						data-test="province"
						[id]="prefix() + '-province'"
						[attr.aria-describedby]="prefix() + '-province-note'"
						[attr.maxlength]="limits.provinceCode"
						[ngModel]="value().provinceCode"
						[ngModelOptions]="{ standalone: true }"
						(ngModelChange)="edit.emit({ provinceCode: $event })"
					/>
				</ngx-tax-field>
				<ngx-tax-field
					label="TAX_ENGINE.ZONE.POSTAL_PATTERN"
					hint="TAX_ENGINE.ZONE.POSTAL_PATTERN_HINT"
					[controlId]="prefix() + '-postal'"
					[error]="errors().postalCodePattern"
				>
					<input
						nbInput
						fullWidth
						fieldSize="small"
						data-test="postal-pattern"
						[id]="prefix() + '-postal'"
						[status]="errors().postalCodePattern ? 'danger' : 'basic'"
						[attr.aria-invalid]="!!errors().postalCodePattern"
						[attr.aria-describedby]="prefix() + '-postal-note'"
						[attr.maxlength]="limits.postalCodePattern"
						[ngModel]="value().postalCodePattern"
						[ngModelOptions]="{ standalone: true }"
						(ngModelChange)="edit.emit({ postalCodePattern: $event })"
					/>
				</ngx-tax-field>
			</div>
			@if (value().regionId) {
				<p class="note" data-test="region">{{ 'TAX_ENGINE.ZONE.REGION' | translate }}</p>
			}
			@if (unreachable(); as key) {
				<p class="note warning" role="status" data-test="unreachable">{{ key | translate }}</p>
			}
		</fieldset>
		<fieldset class="section">
			<legend class="section-title">{{ 'TAX_ENGINE.PERIOD.TITLE' | translate }}</legend>
			<div class="grid">
				<ngx-tax-field label="TAX_ENGINE.PERIOD.STARTS" [controlId]="prefix() + '-starts'">
					<input
						nbInput
						fullWidth
						fieldSize="small"
						type="date"
						data-test="starts"
						[id]="prefix() + '-starts'"
						[ngModel]="value().startsOn"
						[ngModelOptions]="{ standalone: true }"
						(ngModelChange)="edit.emit({ startsOn: $event ?? '' })"
					/>
				</ngx-tax-field>
				<ngx-tax-field
					label="TAX_ENGINE.PERIOD.ENDS"
					[controlId]="prefix() + '-ends'"
					[error]="errors().endsOn"
				>
					<input
						nbInput
						fullWidth
						fieldSize="small"
						type="date"
						data-test="ends"
						[id]="prefix() + '-ends'"
						[status]="errors().endsOn ? 'danger' : 'basic'"
						[attr.aria-invalid]="!!errors().endsOn"
						[attr.aria-describedby]="errors().endsOn ? prefix() + '-ends-note' : null"
						[ngModel]="value().endsOn"
						[ngModelOptions]="{ standalone: true }"
						(ngModelChange)="edit.emit({ endsOn: $event ?? '' })"
					/>
				</ngx-tax-field>
			</div>
			<p class="note">{{ 'TAX_ENGINE.PERIOD.HINT' | translate }}</p>
		</fieldset>
	`,
	styleUrl: '../styles/tax-form.scss'
})
export class TaxScopeFieldsComponent {
	protected readonly places = inject(TaxPlacesService);
	protected readonly limits = TAX_LIMITS;

	readonly prefix = input.required<string>();
	readonly value = input.required<ITaxZoneDraft & ITaxWindowDraft & { regionId: ID | null }>();
	readonly errors = input<TaxFieldErrors>({});
	readonly disabled = input(false);
	/** The translation key of the warning that no document can match these fields, when none can. */
	readonly unreachable = input<string | null>(null);
	readonly edit = output<Partial<ITaxZoneDraft & ITaxWindowDraft>>();
}
