import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { NbAlertModule, NbButtonModule, NbCheckboxModule, NbIconModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { concat, concatMap, defer, EMPTY, forkJoin, map, Observable, of, tap, throwError } from 'rxjs';
import { TaxPageComponent } from '../../components/tax-page.component';
import { TaxPeriodComponent } from '../../components/tax-period.component';
import { TaxRowActionsComponent } from '../../components/tax-row-actions.component';
import { TaxZoneComponent } from '../../components/tax-zone.component';
import { ITaxScope } from '../../services/tax-api.service';
import { TaxPlacesService } from '../../services/tax-places.service';
import { ITaxRegimeDraft, regimeDraft, regimeInput, sameIds, statedMembers } from '../../tax-drafts';
import { HalfSavedError } from '../../tax-errors';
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

	/** Every rate that was read, the deleted ones too. */
	private readonly allRates = signal<ITaxRate[]>([]);
	/** The live rates: the API takes no deleted one into a regime. */
	protected readonly rates = computed(() => this.allRates().filter(({ deletedAt }) => !deletedAt));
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

	protected read(scope: ITaxScope): Observable<ITaxRegime[]> {
		this.places.load();
		return forkJoin({
			regimes: this.resource.all(scope),
			rates: readable(this.api.rates.all(scope, ['regimeMemberships']))
		}).pipe(
			tap(({ rates }) => this.allRates.set(rates)),
			map(({ regimes }) => regimes)
		);
	}

	protected draftOf(regime?: ITaxRegime): Observable<ITaxRegimeDraft> {
		const members$ = regime ? this.api.regimeRates(regime.id as ID) : of([]);
		return members$.pipe(
			map((members) => {
				const deleted = new Set(this.allRates().flatMap(({ id, deletedAt }) => (deletedAt ? [id] : [])));
				// A member that is no rate this page knows is kept, unnamed: it is newer than the list, or the user may
				// not read rates. Left out, a save of the list would take it from the regime.
				const ids = members.map(({ taxRateId }) => taxRateId).filter((id) => !deleted.has(id));
				return regimeDraft(regime, ids);
			})
		);
	}

	/** A regime and its rates are two requests: when the second one fails, the first is taken back. */
	protected write(draft: ITaxRegimeDraft, scope: ITaxScope): Observable<unknown> {
		if (!draft.id) return this.create(draft, scope);
		const { id, rateIds } = draft;
		const before = this.stored;
		const put = (was: ITaxRegimeDraft, now: ITaxRegimeDraft) =>
			this.amend(id, scope, regimeInput(was), regimeInput(now)).pipe(
				tap(() => this.noteWritten(scope, { ...now, rateIds: this.stored.rateIds }))
			);
		const sameRates = !this.unsure && sameIds(before.rateIds, rateIds);
		const rates$ = sameRates ? EMPTY : this.writeRates(id, rateIds, scope);
		const ratesBack$ = sameRates ? EMPTY : this.writeRates(id, before.rateIds, scope);
		return concat(put(before, draft), this.orTakeBack(rates$, put(draft, before), ratesBack$));
	}

	private create(draft: ITaxRegimeDraft, scope: ITaxScope): Observable<unknown> {
		return this.resource.create(scope, statedMembers(regimeInput(draft))).pipe(
			concatMap((created) => {
				const id = created.id as ID;
				const rates$ = this.writeRates(id, draft.rateIds, scope);
				// The rates of a deleted regime stay limited to it and would apply nowhere, and the API takes no empty
				// list. So when it may have written them, the regime is kept and its editor stays open.
				const keep$ = throwError(() => new HalfSavedError());
				return this.completeNew(scope, rates$, draft, { ...draft, id, rateIds: [] }, keep$);
			})
		);
	}

	private writeRates(id: ID, rateIds: ID[], scope: ITaxScope): Observable<unknown> {
		return defer(() => this.api.setRegimeRates(id, rateIds)).pipe(tap(() => this.noteWritten(scope, { rateIds })));
	}

	protected ratesOf({ id }: ITaxRegime): string {
		return (this.rateNames().get(id as ID) ?? []).join(', ');
	}
}
