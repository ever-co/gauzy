import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { NbAlertModule, NbButtonModule, NbCheckboxModule, NbIconModule, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { concat, concatMap, defer, EMPTY, forkJoin, map, Observable, of, tap } from 'rxjs';
import { TaxPageComponent } from '../../components/tax-page.component';
import { TaxPeriodComponent } from '../../components/tax-period.component';
import { TaxRowActionsComponent } from '../../components/tax-row-actions.component';
import { TaxZoneComponent } from '../../components/tax-zone.component';
import { ITaxScope } from '../../services/tax-api.service';
import { TaxPlacesService } from '../../services/tax-places.service';
import {
	clashes,
	ITaxRateDraft,
	partsInput,
	rateDraft,
	rateInput,
	samePartsInput,
	statedMembers
} from '../../tax-drafts';
import { percentOf } from '../../tax-numbers';
import { ITaxCategory, ITaxRate, ITaxRegime } from '../../tax-ui.models';
import { readable, TaxListPage } from '../tax-list-page';
import { TaxRateEditorComponent } from './tax-rate-editor.component';

/** Settings → Tax rates: how much, where, when and for which category, with the parts a rate is split into. */
@Component({
	selector: 'ngx-tax-rates-page',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbAlertModule,
		NbButtonModule,
		NbCheckboxModule,
		NbIconModule,
		NbInputModule,
		TaxPageComponent,
		TaxPeriodComponent,
		TaxRateEditorComponent,
		TaxRowActionsComponent,
		TaxZoneComponent,
		TranslatePipe
	],
	templateUrl: './tax-rates-page.component.html',
	styleUrl: '../../styles/tax-page.scss'
})
export class TaxRatesPageComponent extends TaxListPage<ITaxRate, ITaxRateDraft> {
	private readonly places = inject(TaxPlacesService);
	protected readonly resource = this.api.rates;
	protected readonly editPermission = PermissionsEnum.TAX_RATES_EDIT;
	protected readonly percentOf = percentOf;

	private readonly categories = signal<ITaxCategory[]>([]);
	private readonly regimes = signal<ITaxRegime[]>([]);
	private readonly categoryNames = computed(() => new Map(this.categories().map(({ id, name }) => [id, name])));
	private readonly regimeNames = computed(() => new Map(this.regimes().map(({ id, name }) => [id, name])));
	/** What a rate may be put in; one already in a deleted category keeps naming it. */
	protected readonly categoryOptions = computed(() =>
		this.categories()
			.filter(({ id, deletedAt }) => !deletedAt || id === this.editing()?.taxCategoryId)
			.map(({ id, name }) => ({ value: id, label: name }))
	);

	readonly search = signal('');
	protected readonly found = computed(() => {
		const text = this.search().trim().toLowerCase();
		return this.rows().filter((rate) =>
			[rate.name, rate.code, rate.countryCode, this.categoryName(rate)].some((value) =>
				value?.toLowerCase().includes(text)
			)
		);
	});

	/** The rate and its parts as they stand in the API: an edit writes what differs from them. */
	private stored = rateDraft();

	protected read(scope: ITaxScope): Observable<ITaxRate[]> {
		this.places.load();
		return forkJoin({
			rates: this.resource.all(scope, ['regimeMemberships']),
			categories: readable(this.api.categories.all(scope)),
			regimes: readable(this.api.regimes.all(scope))
		}).pipe(
			tap(({ categories, regimes }) => {
				this.categories.set(categories);
				this.regimes.set(regimes);
			}),
			map(({ rates }) => rates)
		);
	}

	protected draftOf(rate?: ITaxRate): Observable<ITaxRateDraft> {
		const parts$ = rate ? this.api.parts(rate.id as ID) : of([]);
		return parts$.pipe(map((parts) => (this.stored = rateDraft(rate, parts))));
	}

	/**
	 * A rate and its parts are two requests, and the API checks one against the other: a rate that becomes a fixed one
	 * needs its fixed part first, a rate that stops being one lets go of it after.
	 */
	protected write(draft: ITaxRateDraft): Observable<unknown> {
		if (!draft.id) return this.create(draft);
		const { id } = draft;
		const before = this.stored;
		const rate$ = this.amend(id, rateInput(before), rateInput(draft)).pipe(
			tap(() => (this.stored = { ...draft, parts: this.stored.parts }))
		);
		const parts$ = samePartsInput(before.parts, draft.parts) ? EMPTY : this.writeParts(id, draft);
		const becomesFixed = draft.amountType === 'FIXED' && before.amountType !== 'FIXED';
		return becomesFixed ? concat(parts$, rate$) : concat(rate$, parts$);
	}

	/** Once the rate exists the editor is about that rate, so a save repeated after its parts were refused edits it. */
	private create(draft: ITaxRateDraft): Observable<unknown> {
		return this.resource.create(this.scope, statedMembers(rateInput(draft))).pipe(
			concatMap((created) => {
				const id = created.id as ID;
				this.stored = { ...draft, id, parts: [] };
				if (!draft.parts.length) return of(created);
				this.editing.set({ ...draft, id });
				return this.writeParts(id, draft);
			})
		);
	}

	private writeParts(id: ID, { parts }: ITaxRateDraft): Observable<unknown> {
		return defer(() => this.api.setParts(id, this.scope, partsInput(parts))).pipe(
			tap(() => (this.stored = { ...this.stored, parts }))
		);
	}

	/** A rate keeps its code when it changes, so two may share one as long as they never apply together. */
	protected override recoveryObstacle(rate: ITaxRate): string | null {
		return this.live().some((other) => clashes(rate, other)) ? 'TAX_ENGINE.ERRORS.CODE_TAKEN' : null;
	}

	protected categoryName({ taxCategoryId }: ITaxRate): string {
		return this.categoryNames().get(taxCategoryId) ?? '';
	}

	/** The regimes a rate is limited to, by name. */
	protected regimesOf({ regimeMemberships = [] }: ITaxRate): string {
		return regimeMemberships
			.map(({ taxRegimeId }) => this.regimeNames().get(taxRegimeId) ?? taxRegimeId)
			.join(', ');
	}
}
