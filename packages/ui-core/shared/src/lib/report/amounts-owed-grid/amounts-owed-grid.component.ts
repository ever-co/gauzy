import { AfterViewInit, ChangeDetectorRef, Component, Input, OnInit, ChangeDetectionStrategy } from '@angular/core';
import {
	IAmountOwedReport,
	IGetTimeLogReportInput,
	ITimeLogFilters,
	ReportGroupByFilter,
	ReportGroupFilterEnum
} from '@gauzy/contracts';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { TranslateService } from '@ngx-translate/core';
import { filter, tap } from 'rxjs/operators';
import { BehaviorSubject } from 'rxjs';
import { DateRangePickerBuilderService, Store, TimesheetService } from '@gauzy/ui-core/core';
import { distinctUntilChange, isEmpty } from '@gauzy/ui-core/common';
import { BaseSelectorFilterComponent, TimeZoneService } from '../../timesheet/gauzy-filters';

type AmountOwedRow = IAmountOwedReport['employees'][number];

/** What a set of rows adds up to: hours across all of them, amounts one per currency (never added across currencies). */
export interface IAmountOwedTotal {
	duration: number;
	amounts: { currency: string | null; amount: number }[];
}

/** The currency a row's amount is in: the one the API states, else the employee's billing currency. */
export function amountOwedRowCurrency(row: AmountOwedRow): string | null {
	return row?.currency ?? row?.employee?.billRateCurrency ?? null;
}

/** Sums rows into total hours and one amount per currency, in the order the currencies first appear. */
export function sumAmountsOwed(rows: AmountOwedRow[]): IAmountOwedTotal {
	const amounts = new Map<string | null, number>();
	let duration = 0;
	for (const row of rows || []) {
		duration += Number(row?.duration) || 0;
		const currency = amountOwedRowCurrency(row);
		amounts.set(currency, (amounts.get(currency) || 0) + (Number(row?.amount) || 0));
	}
	return { duration, amounts: Array.from(amounts, ([currency, amount]) => ({ currency, amount })) };
}

@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ga-amounts-owed-grid',
	templateUrl: './amounts-owed-grid.component.html',
	styleUrls: ['./amounts-owed-grid.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class AmountsOwedGridComponent extends BaseSelectorFilterComponent implements OnInit, AfterViewInit {
	public loading: boolean;
	public groupBy: ReportGroupByFilter = ReportGroupFilterEnum.date;
	public dailyData: IAmountOwedReport[];
	/** Each day's total, in the same order as `dailyData`. */
	public dayTotals: IAmountOwedTotal[] = [];
	/** The total for the whole selected range. */
	public grandTotal: IAmountOwedTotal = { duration: 0, amounts: [] };

	/**
	 *
	 */
	private _filters: ITimeLogFilters;
	get filters(): ITimeLogFilters {
		return this._filters;
	}
	@Input() set filters(value: ITimeLogFilters) {
		this._filters = value || {};
		this.subject$.next(true);
	}

	private payloads$: BehaviorSubject<ITimeLogFilters> = new BehaviorSubject(null);

	constructor(
		private readonly cd: ChangeDetectorRef,
		private readonly timesheetService: TimesheetService,
		public readonly translateService: TranslateService,
		protected readonly store: Store,
		protected readonly dateRangePickerBuilderService: DateRangePickerBuilderService,
		protected readonly timeZoneService: TimeZoneService
	) {
		super(store, translateService, dateRangePickerBuilderService, timeZoneService);
	}

	ngOnInit() {
		this.subject$
			.pipe(
				filter(() => !!this.organization),
				tap(() => this.prepareRequest()),
				untilDestroyed(this)
			)
			.subscribe();
		this.payloads$
			.pipe(
				distinctUntilChange(),
				filter((payloads: ITimeLogFilters) => !!payloads),
				tap(() => this.getAmountsOwed()),
				untilDestroyed(this)
			)
			.subscribe();
	}

	ngAfterViewInit() {
		this.cd.detectChanges();
	}

	/**
	 * Get header selectors request and Gauzy timesheet filters request.
	 */
	prepareRequest(): void {
		if (isEmpty(this.request) || isEmpty(this.filters)) {
			return;
		}

		// Create a request object of type IGetTimeLogReportInput
		const request: IGetTimeLogReportInput = {
			...this.getFilterRequest(this.request),
			groupBy: this.groupBy
		};

		// Notify subscribers about the filter change
		this.payloads$.next(request);
	}

	/**
	 * Updates Gauzy timesheet default filters and notifies subscribers about the change.
	 *
	 * @param filters - An object representing time log filters (ITimeLogFilters).
	 */
	filtersChange(filters: ITimeLogFilters): void {
		// Create a shallow copy of the filters and update the class property
		this.filters = { ...filters };

		// Notify subscribers about the filter change
		this.subject$.next(true);
	}

	/**
	 * Asynchronously retrieves amounts owed reports, updates the 'dailyData' property, and handles the loading state.
	 *
	 * @returns {Promise<void>}
	 */
	async getAmountsOwed(): Promise<void> {
		// Check if organization or request is not provided, resolve the Promise without further action
		if (!this.organization || isEmpty(this.request)) {
			return;
		}

		// Clear previous data and set the loading flag to true
		this.setData([]);
		this.loading = true;

		try {
			// Get the current payloads from the observable
			const payloads = this.payloads$.getValue();

			// Fetch the owed amount report data from the timesheetService
			this.setData(await this.timesheetService.getOwedAmountReport(payloads));
		} catch (error) {
			// Log any errors during the process
			console.error('Error while retrieving amounts owed reports:', error);
			// Optionally: this.notificationService.showError('Failed to retrieve amounts owed reports.');
		} finally {
			// Set the loading flag to false, regardless of success or failure
			this.loading = false;
		}
	}

	/** Stores the report and works out the day and range totals from it. */
	private setData(data: IAmountOwedReport[]): void {
		this.dailyData = data || [];
		this.dayTotals = this.dailyData.map((day) => sumAmountsOwed(day.employees));
		this.grandTotal = sumAmountsOwed(this.dailyData.flatMap((day) => day.employees || []));
	}
}
