import { ChangeDetectionStrategy, Component } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NbCheckboxModule, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { TaxEditor } from '../../components/tax-editor';
import { TaxFieldComponent } from '../../components/tax-field.component';
import { TaxFormComponent } from '../../components/tax-form.component';
import { categoryErrors, ITaxCategoryDraft, TaxFieldErrors } from '../../tax-drafts';
import { TAX_LIMITS } from '../../tax-ui.constants';

/** The form of a tax category. */
@Component({
	selector: 'ngx-tax-category-editor',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [FormsModule, NbCheckboxModule, NbInputModule, TaxFieldComponent, TaxFormComponent, TranslatePipe],
	template: `
		<ngx-tax-form
			[heading]="draft().id ? 'TAX_ENGINE.CATEGORIES.EDIT_TITLE' : 'TAX_ENGINE.CATEGORIES.NEW'"
			[saving]="saving()"
			[readOnly]="readOnly()"
			[invalid]="invalid()"
			[failure]="failure()"
			(accept)="submit()"
			(dismiss)="dismiss.emit()"
		>
			<div class="section grid">
				<ngx-tax-field
					label="TAX_ENGINE.COMMON.NAME"
					controlId="tax-category-name"
					[required]="true"
					[error]="errors().name"
				>
					<input
						nbInput
						fullWidth
						fieldSize="small"
						id="tax-category-name"
						data-test="name"
						aria-required="true"
						aria-describedby="tax-category-name-note"
						[status]="errors().name ? 'danger' : 'basic'"
						[attr.aria-invalid]="!!errors().name"
						[attr.maxlength]="limits.name"
						[ngModel]="draft().name"
						[ngModelOptions]="{ standalone: true }"
						(ngModelChange)="patch({ name: $event })"
					/>
				</ngx-tax-field>
				<ngx-tax-field
					label="TAX_ENGINE.COMMON.CODE"
					hint="TAX_ENGINE.CATEGORIES.CODE_HINT"
					controlId="tax-category-code"
					[required]="true"
					[error]="errors().code"
				>
					<input
						nbInput
						fullWidth
						fieldSize="small"
						id="tax-category-code"
						data-test="code"
						aria-required="true"
						aria-describedby="tax-category-code-note"
						[status]="errors().code ? 'danger' : 'basic'"
						[attr.aria-invalid]="!!errors().code"
						[attr.maxlength]="limits.code"
						[ngModel]="draft().code"
						[ngModelOptions]="{ standalone: true }"
						(ngModelChange)="patch({ code: $event })"
					/>
				</ngx-tax-field>
				<ngx-tax-field class="wide" label="TAX_ENGINE.COMMON.DESCRIPTION" controlId="tax-category-description">
					<textarea
						nbInput
						fullWidth
						rows="2"
						id="tax-category-description"
						data-test="description"
						[ngModel]="draft().description"
						[ngModelOptions]="{ standalone: true }"
						(ngModelChange)="patch({ description: $event })"
					></textarea>
				</ngx-tax-field>
				<div class="wide">
					<nb-checkbox
						data-test="default"
						[checked]="draft().isDefault"
						[disabled]="locked()"
						(checkedChange)="patch({ isDefault: $event })"
					>
						{{ 'TAX_ENGINE.CATEGORIES.DEFAULT' | translate }}
					</nb-checkbox>
					<p class="note">{{ 'TAX_ENGINE.CATEGORIES.DEFAULT_HINT' | translate }}</p>
				</div>
			</div>
		</ngx-tax-form>
	`,
	styleUrl: '../../styles/tax-form.scss'
})
export class TaxCategoryEditorComponent extends TaxEditor<ITaxCategoryDraft, 'name' | 'code'> {
	protected readonly limits = TAX_LIMITS;

	protected check(draft: ITaxCategoryDraft): TaxFieldErrors<'name' | 'code'> {
		return categoryErrors(draft);
	}
}
