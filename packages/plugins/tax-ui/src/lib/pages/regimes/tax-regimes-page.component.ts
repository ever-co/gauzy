import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { NbAlertModule, NbButtonModule, NbCheckboxModule, NbIconModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { concat, concatMap, defer, EMPTY, forkJoin, map, Observable, of, tap } from 'rxjs';
import { TaxPageComponent } from '../../components/tax-page.component';
import { TaxPeriodComponent } from '../../components/tax-period.component';
import { TaxRowActionsComponent } from '../../components/tax-row-actions.component';
import { TaxZoneComponent } from '../../components/tax-zone.component';
import { ITaxScope } from '../../services/tax-api.service';
import { TaxPlacesService } from '../../services/tax-places.service';
import { ITaxRegimeDraft, regimeDraft, regimeInput, sameIds, statedMembers } from '../../tax-drafts';
import { ITaxRate, ITaxRegime } from '../../tax-ui.models';
import { readable, TaxListPage } from '../tax-list-page';
import { TaxRegimeEditorComponent } from './tax-regime-editor.component';

/** Settings → Tax regimes: rates that apply only to some customers or destinations, next to the general ones. */
@Component({
	selector: 'ngx-tax-regimes-page',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		NbAlertModule,
		NbButtonModule,
		NbCheckboxModule,
		NbIconModule,
		TaxPageComponent,
		TaxPeriodComponent,
		TaxRegimeEditorComponent,
		TaxRowActionsComponent,
		TaxZoneComponent,
		TranslatePipe
	],
	templateUrl: './tax-regimes-page.component.html',
	styleUrl: '../../styles/tax-page.scss'
})
export class TaxRegimesPageComponent extends TaxListPage<ITaxRegime, ITaxRegimeDraft> {
	private readonly places = inject(TaxPlacesService);
	protected readonly resource = this.api.regimes;
	protected readonly editPermission = PermissionsEnum.TAX_REGIMES_EDIT;

	/** The live rates: the API takes no deleted one into a regime. */
	protected readonly rates = signal<ITaxRate[]>([]);
	/** The rates of each regime, by name. */
	private readonly rateNames = computed(() => {
		const names = new Map<ID, string[]>();
		for (const { name, regimeMemberships = [] } of this.rates()) {
			for (const { taxRegimeId } of regimeMemberships) {
				names.set(taxRegimeId, [...(names.get(taxRegimeId) ?? []), name]);
			}
		}
		return names;
	});

	/** The regime and its rates as they stand in the API: an edit writes what differs from them. */
	private stored = regimeDraft();

	protected read(scope: ITaxScope): Observable<ITaxRegime[]> {
		this.places.load();
		return forkJoin({
			regimes: this.resource.all(scope),
			rates: readable(this.api.rates.all(scope, ['regimeMemberships']))
		}).pipe(
			tap(({ rates }) => this.rates.set(rates.filter(({ deletedAt }) => !deletedAt))),
			map(({ regimes }) => regimes)
		);
	}

	protected draftOf(regime?: ITaxRegime): Observable<ITaxRegimeDraft> {
		const members$ = regime ? this.api.regimeRates(regime.id as ID) : of([]);
		return members$.pipe(
			map((members) => {
				const live = new Set(this.rates().map(({ id }) => id));
				// Without the permission to read rates every member is kept as it is, unnamed.
				const ids = members.map(({ taxRateId }) => taxRateId).filter((id) => !live.size || live.has(id));
				return (this.stored = regimeDraft(regime, ids));
			})
		);
	}

	protected write(draft: ITaxRegimeDraft): Observable<unknown> {
		if (!draft.id) return this.create(draft);
		const { id } = draft;
		const before = this.stored;
		const regime$ = this.amend(id, regimeInput(before), regimeInput(draft)).pipe(
			tap(() => (this.stored = { ...draft, rateIds: this.stored.rateIds }))
		);
		return concat(regime$, sameIds(before.rateIds, draft.rateIds) ? EMPTY : this.writeRates(id, draft));
	}

	/** Once the regime exists the editor is about that regime, so a repeated save does not create it twice. */
	private create(draft: ITaxRegimeDraft): Observable<unknown> {
		return this.resource.create(this.scope, statedMembers(regimeInput(draft))).pipe(
			concatMap((created) => {
				const id = created.id as ID;
				this.stored = { ...draft, id, rateIds: [] };
				this.editing.set({ ...draft, id });
				return this.writeRates(id, draft);
			})
		);
	}

	private writeRates(id: ID, { rateIds }: ITaxRegimeDraft): Observable<unknown> {
		return defer(() => this.api.setRegimeRates(id, rateIds)).pipe(
			tap(() => (this.stored = { ...this.stored, rateIds }))
		);
	}

	protected ratesOf({ id }: ITaxRegime): string {
		return (this.rateNames().get(id as ID) ?? []).join(', ');
	}
}
