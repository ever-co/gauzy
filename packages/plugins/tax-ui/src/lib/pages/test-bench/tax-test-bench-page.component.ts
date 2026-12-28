import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbCheckboxModule, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import {
	catchError,
	distinctUntilChanged,
	EMPTY,
	filter,
	forkJoin,
	map,
	Observable,
	of,
	Subject,
	switchMap
} from 'rxjs';
import { ID, IOrganization } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';
import { TaxFieldComponent } from '../../components/tax-field.component';
import { TaxPageComponent } from '../../components/tax-page.component';
import { ITaxOption, TaxSelectComponent } from '../../components/tax-select.component';
import { ITaxScope, TaxApiService } from '../../services/tax-api.service';
import { TaxPlacesService } from '../../services/tax-places.service';
import { startOfDay } from '../../tax-drafts';
import { refusalText, TaxPageView, viewOfLoadError } from '../../tax-errors';
import { decimalText, percentOf } from '../../tax-numbers';
import { TAX_LIMITS } from '../../tax-ui.constants';
import {
	IResolvedTaxRate,
	IResolvedTaxRegime,
	ITaxCalculateRequest,
	ITaxCalculation,
	ITaxLineDraft,
	ITaxRecord,
	ITaxResolveRequest,
	TaxDirection
} from '../../tax-ui.models';
import { readable } from '../tax-list-page';

/** What the form asks: a category, a destination, a regime and an amount. */
export interface ITaxBenchDraft {
	taxCategoryId: ID | null;
	/** An assigned regime, or none for the one the destination falls under. */
	taxRegimeId: ID | null;
	direction: TaxDirection;
	countryCode: string | null;
	provinceCode: string;
	postalCode: string;
	registered: boolean;
	pricesIncludeTax: boolean;
	on: string;
	amount: number | null;
	quantity: number | null;
	currency: string | null;
}

/** A route's answer, or the reason it gave none. */
export interface ITaxAnswer<T> {
	value?: T;
	refusal?: string;
}

export interface ITaxBenchAnswers {
	regime: ITaxAnswer<IResolvedTaxRegime | null>;
	rates: ITaxAnswer<IResolvedTaxRate[]>;
	calculation: ITaxAnswer<ITaxCalculation>;
}

const DOCUMENT_SIDES: ITaxOption<TaxDirection>[] = [
	{ value: 'SALE', labelKey: 'TAX_ENGINE.TEST_BENCH.SALE' },
	{ value: 'PURCHASE', labelKey: 'TAX_ENGINE.TEST_BENCH.PURCHASE' }
];

function blankDraft(currency: string | null): ITaxBenchDraft {
	return {
		taxCategoryId: null,
		taxRegimeId: null,
		direction: 'SALE',
		countryCode: null,
		provinceCode: '',
		postalCode: '',
		registered: false,
		pricesIncludeTax: false,
		on: '',
		amount: 100,
		quantity: 1,
		currency
	};
}

/** The members every route takes. An empty field is left out, which is what a document without it would do. */
export function benchRequest(draft: ITaxBenchDraft): ITaxResolveRequest {
	return {
		taxCategoryId: draft.taxCategoryId ?? undefined,
		taxRegimeId: draft.taxRegimeId ?? undefined,
		partyTaxRegistrationPresent: draft.registered,
		documentDirection: draft.direction,
		countryCode: draft.countryCode ?? undefined,
		provinceCode: draft.provinceCode.trim() || undefined,
		postalCode: draft.postalCode.trim() || undefined,
		regionTaxInclusive: draft.pricesIncludeTax,
		at: startOfDay(draft.on) ?? undefined
	};
}

/** The same question with its amount, as one line of the category. The API takes amounts as text, never as numbers. */
export function benchCalculation(draft: ITaxBenchDraft): ITaxCalculateRequest {
	const { taxCategoryId, ...terms } = benchRequest(draft);
	const amount = decimalText(draft.amount) ?? '0';
	return {
		...terms,
		currency: draft.currency ?? '',
		lines: [{ taxCategoryId, amount, quantity: decimalText(draft.quantity) ?? undefined }]
	};
}

function answerOf<T>(request: Observable<T>): Observable<ITaxAnswer<T>> {
	return request.pipe(
		map((value) => ({ value })),
		catchError((error: unknown) => of({ refusal: refusalText(error, 'TAX_ENGINE.TEST_BENCH.NO_ANSWER') }))
	);
}

/**
 * Settings → Tax test bench: how a sale or a purchase would be taxed with the settings as they are. It asks the routes
 * documents are taxed through and writes nothing.
 *
 * The three answers stand apart on purpose. The route that lists the rates of a destination selects no regime, so its
 * answer is the general rates only; the calculation does select one, and its tax lines are the rates that apply.
 */
@Component({
	selector: 'ngx-tax-test-bench-page',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		CurrencyPipe,
		FormsModule,
		NbButtonModule,
		NbCheckboxModule,
		NbInputModule,
		TaxFieldComponent,
		TaxPageComponent,
		TaxSelectComponent,
		TranslatePipe
	],
	templateUrl: './tax-test-bench-page.component.html',
	styleUrls: ['../../styles/tax-page.scss', '../../styles/tax-form.scss', './tax-test-bench-page.component.scss']
})
export class TaxTestBenchPageComponent implements OnInit {
	private readonly api = inject(TaxApiService);
	private readonly store = inject(Store);
	private readonly destroyRef = inject(DestroyRef);
	protected readonly places = inject(TaxPlacesService);

	protected readonly limits = TAX_LIMITS;
	protected readonly sides = DOCUMENT_SIDES;
	protected readonly percentOf = percentOf;

	readonly view = signal<TaxPageView>('loading');
	protected readonly categories = signal<ITaxOption<unknown>[]>([]);
	protected readonly regimes = signal<ITaxOption<unknown>[]>([]);
	readonly draft = signal(blankDraft(null));
	readonly attempted = signal(false);
	readonly asking = signal(false);
	/** The answers to the question in the form; another question has none yet. */
	readonly answers = signal<ITaxBenchAnswers | null>(null);

	protected readonly amountError = computed(() => {
		const { amount } = this.draft();
		return this.attempted() && amount === null ? 'TAX_ENGINE.ERRORS.REQUIRED' : null;
	});
	protected readonly quantityError = computed(() => {
		const { quantity } = this.draft();
		return this.attempted() && !(quantity !== null && quantity > 0) ? 'TAX_ENGINE.ERRORS.QUANTITY' : null;
	});
	protected readonly currencyError = computed(() =>
		this.attempted() && !this.draft().currency ? 'TAX_ENGINE.ERRORS.CURRENCY' : null
	);

	private scope!: ITaxScope;
	private readonly read$ = new Subject<void>();
	private readonly ask$ = new Subject<ITaxBenchDraft | null>();

	ngOnInit(): void {
		this.read$
			.pipe(
				switchMap(() => {
					this.view.set('loading');
					return forkJoin({
						categories: readable(this.api.categories.all(this.scope)),
						regimes: readable(this.api.regimes.all(this.scope))
					}).pipe(
						catchError((error: unknown) => {
							this.view.set(viewOfLoadError(error));
							return EMPTY;
						})
					);
				}),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe(({ categories, regimes }) => {
				this.categories.set(this.choices(categories));
				this.regimes.set(this.choices(regimes));
				this.view.set('ready');
			});

		this.ask$
			.pipe(
				switchMap((draft) => {
					this.answers.set(null);
					this.asking.set(!!draft);
					if (!draft) return EMPTY;
					const request = benchRequest(draft);
					return forkJoin({
						regime: answerOf(this.api.resolveRegime(request)),
						rates: answerOf(this.api.resolveRates(request)),
						calculation: answerOf(this.api.calculate(benchCalculation(draft)))
					});
				}),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((answers) => {
				this.answers.set(answers);
				this.asking.set(false);
			});

		this.store.selectedOrganization$
			.pipe(
				filter(
					(organization: IOrganization | null | undefined): organization is IOrganization =>
						!!organization?.id
				),
				distinctUntilChanged((left, right) => left.id === right.id),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe(({ id, tenantId, currency }) => {
				this.scope = { organizationId: id as ID, tenantId: (tenantId ?? this.store.user?.tenantId) as ID };
				this.places.load();
				this.attempted.set(false);
				this.draft.set(blankDraft(currency ?? null));
				this.ask$.next(null);
				this.reload();
			});
	}

	reload(): void {
		this.read$.next();
	}

	patch(change: Partial<ITaxBenchDraft>): void {
		this.draft.update((draft) => ({ ...draft, ...change }));
		this.ask$.next(null);
	}

	ask(): void {
		this.attempted.set(true);
		if (this.amountError() || this.quantityError() || this.currencyError()) return;
		this.ask$.next(this.draft());
	}

	/** A fixed amount per unit: its tax line still names the percentage of the rate, which it does not charge. */
	protected isFixedLine({ metadata }: ITaxLineDraft): boolean {
		return metadata?.amountType === 'FIXED';
	}

	private choices(records: ITaxRecord[]): ITaxOption<unknown>[] {
		return records
			.filter(({ deletedAt }) => !deletedAt)
			.map(({ id, name, code }) => ({ value: id, label: code ? `${name} (${code})` : name }))
			.sort((left, right) => left.label.localeCompare(right.label));
	}
}
