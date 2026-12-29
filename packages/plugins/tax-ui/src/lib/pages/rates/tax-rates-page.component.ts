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
import { ITaxScope, TaxInput } from '../../services/tax-api.service';
import { TaxPlacesService } from '../../services/tax-places.service';
import {
	asStored,
	clashes,
	ITaxPartDraft,
	ITaxRateDraft,
	partsInput,
	rateDraft,
	rateInput,
	rateInputBefore,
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
		return parts$.pipe(map((parts) => rateDraft(rate, parts)));
	}

	/**
	 * A rate and its parts are two requests, and the API checks one against the other: a rate that becomes a fixed one
	 * needs its fixed part first, a rate that stops being one lets go of it after.
	 *
	 * With the parts of the one kind and still the other kind, a rate charges what nobody asked for. So a request that
	 * fails takes the ones before it back, and what the API may refuse, such as a code that is in use, goes before the
	 * parts.
	 */
	protected write(draft: ITaxRateDraft, scope: ITaxScope): Observable<unknown> {
		if (!draft.id) return this.create(draft, scope);
		const { id, parts } = draft;
		const before = this.stored;
		const from = rateInputBefore(before, draft);
		const to = rateInput(draft);
		const put = (was: TaxInput<ITaxRate>, now: TaxInput<ITaxRate>, written: ITaxRateDraft) =>
			this.amend(id, scope, was, now).pipe(
				tap(() => this.noteWritten(scope, { ...written, parts: this.stored.parts }))
			);
		const sameParts = !this.unsure && samePartsInput(before.parts, parts);
		const parts$ = sameParts ? EMPTY : this.writeParts(id, parts, scope);
		const partsBack$ = sameParts ? EMPTY : this.writeParts(id, before.parts, scope);
		if (draft.amountType !== 'FIXED' || before.amountType === 'FIXED') {
			return concat(put(from, to, draft), this.orTakeBack(parts$, put(to, from, before), partsBack$));
		}

		const { amountType, percent } = before;
		const others = { ...to, amountType: from.amountType, rate: from.rate };
		const notFixed = { ...draft, amountType, percent };
		const othersBack$ = put(others, from, before);
		return concat(
			put(from, others, notFixed),
			this.orTakeBack(parts$, othersBack$, partsBack$),
			this.orTakeBack(
				put(others, to, asStored(draft)),
				concat(partsBack$, othersBack$),
				put(to, others, notFixed)
			)
		);
	}

	private create(draft: ITaxRateDraft, scope: ITaxScope): Observable<unknown> {
		return this.resource.create(scope, statedMembers(rateInput(draft))).pipe(
			concatMap((created) => {
				if (!draft.parts.length) return of(created);
				const id = created.id as ID;
				const parts$ = this.writeParts(id, draft.parts, scope);
				return this.completeNew(scope, parts$, draft, { ...asStored(draft), id, parts: [] });
			})
		);
	}

	private writeParts(id: ID, parts: ITaxPartDraft[], scope: ITaxScope): Observable<unknown> {
		return defer(() => this.api.setParts(id, scope, partsInput(parts))).pipe(
			tap(() => this.noteWritten(scope, { parts }))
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
