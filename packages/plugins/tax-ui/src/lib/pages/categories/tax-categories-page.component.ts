import { ChangeDetectionStrategy, Component } from '@angular/core';
import { PermissionsEnum } from '@gauzy/contracts';
import { NbAlertModule, NbButtonModule, NbCheckboxModule, NbIconModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { Observable, of } from 'rxjs';
import { TaxPageComponent } from '../../components/tax-page.component';
import { TaxRowActionsComponent } from '../../components/tax-row-actions.component';
import { ITaxScope } from '../../services/tax-api.service';
import { categoryDraft, categoryInput, ITaxCategoryDraft, statedMembers } from '../../tax-drafts';
import { ITaxCategory } from '../../tax-ui.models';
import { TaxListPage } from '../tax-list-page';
import { TaxCategoryEditorComponent } from './tax-category-editor.component';

/** Settings → Tax categories: what the things an organization sells and buys are taxed as. */
@Component({
	selector: 'ngx-tax-categories-page',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		NbAlertModule,
		NbButtonModule,
		NbCheckboxModule,
		NbIconModule,
		TaxCategoryEditorComponent,
		TaxPageComponent,
		TaxRowActionsComponent,
		TranslatePipe
	],
	templateUrl: './tax-categories-page.component.html',
	styleUrl: '../../styles/tax-page.scss'
})
export class TaxCategoriesPageComponent extends TaxListPage<ITaxCategory, ITaxCategoryDraft> {
	protected readonly resource = this.api.categories;
	protected readonly editPermission = PermissionsEnum.TAX_CATEGORIES_EDIT;

	protected read(scope: ITaxScope): Observable<ITaxCategory[]> {
		return this.resource.all(scope);
	}

	protected draftOf(category?: ITaxCategory): Observable<ITaxCategoryDraft> {
		return of(categoryDraft(category));
	}

	protected write(draft: ITaxCategoryDraft, scope: ITaxScope): Observable<unknown> {
		const input = categoryInput(draft);
		return draft.id
			? this.amend(draft.id, scope, categoryInput(this.stored), input)
			: this.resource.create(scope, statedMembers(input));
	}

	/** One default per organization, as one code: the default of today would have a rival. */
	protected override recoveryObstacle(category: ITaxCategory): string | null {
		const rival = category.isDefault && this.live().some(({ isDefault }) => isDefault);
		return rival ? 'TAX_ENGINE.ERRORS.DEFAULT_TAKEN' : super.recoveryObstacle(category);
	}
}
