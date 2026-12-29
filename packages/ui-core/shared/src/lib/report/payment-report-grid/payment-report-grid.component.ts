import {
	AfterViewInit,
	ChangeDetectorRef,
	Component,
	EventEmitter,
	inject,
	Input,
	OnInit,
	Output,
	signal,
	ChangeDetectionStrategy
} from '@angular/core';
import { filter, tap } from 'rxjs/operators';
import { BehaviorSubject } from 'rxjs';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { TranslateService } from '@ngx-translate/core';
import {
	IGetTimeLogReportInput,
	IPaymentReportData,
	ITimeLogFilters,
	ReportGroupByFilter,
	ReportGroupFilterEnum
} from '@gauzy/contracts';
import { distinctUntilChange, isEmpty, LatestRequest } from '@gauzy/ui-core/common';
import { DateRangePickerBuilderService, PaymentService, Store } from '@gauzy/ui-core/core';
import { BaseSelectorFilterComponent, TimeZoneService } from '../../timesheet/gauzy-filters';
import { buildReportExportFileName, ReportExportFormatEnum, ReportExportService } from '../export';
import { buildPaymentReportExportTable, PAYMENT_REPORT_EXPORT_NAME } from './payment-report-export';

/** The payments the grid shows, once the latest request has answered them, with that request. */
export interface IPaymentReportGridEvent {
	/** The request the payments answer. */
	request: IGetTimeLogReportInput;
	/** The report as the grid holds it, in the grouping `request.groupBy` names. */
	data: IPaymentReportData[];
}

@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ga-payment-report-grid',
	templateUrl: './payment-report-grid.component.html',
	styleUrls: ['./payment-report-grid.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class PaymentReportGridComponent extends BaseSelectorFilterComponent implements OnInit, AfterViewInit {
	dailyData: IPaymentReportData[] = [];
	loading: boolean = false;
	groupBy: ReportGroupByFilter = ReportGroupFilterEnum.date;

	/**
	 * The latest request has answered: the payments the grid now shows. An older request that answers late, or a
	 * request that fails, emits nothing.
	 */
	@Output() reportLoaded = new EventEmitter<IPaymentReportGridEvent>();

	private readonly reportExportService = inject(ReportExportService);

	/**
	 * Keeps the report requests in order: every filter or grouping change starts one, and they can overlap. Only
	 * the latest may show its rows and end the loading state; an older answer that lands later is dropped.
	 */
	private readonly reportRequests = new LatestRequest();

	/**
	 * The request the rows on screen answer; `null` while the latest request is pending or failed.
	 *
	 * A signal, because new filters reach the grid while the page is being rendered: the request they start makes the
	 * page render again whatever it already read from `canExport`.
	 */
	private readonly loadedRequest = signal<IGetTimeLogReportInput | null>(null);

	private _filters: ITimeLogFilters;
	get filters(): ITimeLogFilters {
		return this._filters;
	}
	@Input() set filters(value: ITimeLogFilters) {
		this._filters = value || {};
		this.subject$.next(true);
	}

	payloads$: BehaviorSubject<ITimeLogFilters> = new BehaviorSubject(null);

	constructor(
		public readonly translateService: TranslateService,
		private readonly paymentService: PaymentService,
		private readonly cd: ChangeDetectorRef,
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
				tap(() => this.getPaymentReport()),
				untilDestroyed(this)
			)
			.subscribe();
	}

	ngAfterViewInit() {
		this.cd.detectChanges();
	}

	/**
	 * Prepares the request by applying filters and updating the payloads observable.
	 */
	prepareRequest() {
		if (isEmpty(this.request) || isEmpty(this.filters)) {
			return;
		}

		const request: IGetTimeLogReportInput = {
			...this.getFilterRequest(this.request),
			groupBy: this.groupBy
		};
		this.payloads$.next(request);
	}

	/**
	 * Gauzy timesheet default filters
	 *
	 * @param filters
	 */
	filtersChange(filters: ITimeLogFilters): void {
		this.filters = { ...filters };
		this.subject$.next(true);
	}

	/**
	 * Change by group filter
	 */
	groupByChange() {
		this.subject$.next(true);
	}

	/**
	 * Asynchronously retrieves the payment report based on the provided request parameters.
	 *
	 * @returns {Promise<void>} A Promise that resolves to the payment report data.
	 */
	async getPaymentReport(): Promise<void> {
		// Check if the organization and request are available
		if (!this.organization || isEmpty(this.request)) {
			return;
		}

		// The request to send (the latest payload), and its place in the sequence of requests
		const payloads = this.payloads$.getValue() as IGetTimeLogReportInput;
		const ticket = this.reportRequests.start();

		// Clear previous data (it no longer answers the current filters) and set loading to true
		this.dailyData = [];
		this.loadedRequest.set(null);
		this.loading = true;

		try {
			// Retrieve payments report using the payment service
			const data = await this.paymentService.getPaymentsReport(payloads);

			// A newer request started meanwhile: its answer, not this one, belongs on screen
			if (!this.reportRequests.isLatest(ticket)) {
				return;
			}

			this.dailyData = data;
			this.loadedRequest.set(payloads);
			this.reportLoaded.emit({ request: payloads, data });
		} catch (error) {
			// Only the latest request's failure is the report's; a superseded one no longer matters
			if (this.reportRequests.isLatest(ticket)) {
				console.error('Error while retrieving payments reports:', error);
				// Optionally: this.notificationService.showError('Failed to retrieve payment reports.');
			}
		} finally {
			// Only the latest request ends the loading state: while a newer one is pending, the grid is still loading
			if (this.reportRequests.isLatest(ticket)) {
				this.loading = false;
			}
		}
	}

	/**
	 * Whether there is anything to export: the latest report request has answered with payments, so the rows on
	 * screen belong to the current filters, in the grouping the grid shows.
	 */
	get canExport(): boolean {
		const loadedRequest = this.loadedRequest();
		return !this.loading && this.dailyData?.length > 0 && loadedRequest?.groupBy === this.groupBy;
	}

	/**
	 * Downloads the payments the grid shows — for the current filters, in its current grouping — as a file named
	 * after the report and the selected date range.
	 *
	 * It only serializes what the grid already fetched, so it exports exactly what the caller can see; it does
	 * nothing while that is not the answer to the current filters and grouping (see `canExport`).
	 *
	 * @param format - The format to export to: CSV, or one a plugin registered through `REPORT_EXPORTERS`.
	 */
	exportReport(format: string = ReportExportFormatEnum.CSV): void {
		if (!this.canExport) {
			return;
		}
		// Read the rows in the grouping they were requested in: their shape depends on it
		const table = buildPaymentReportExportTable(this.dailyData, this.loadedRequest().groupBy, (key) =>
			this.getTranslation(key)
		);
		this.reportExportService.export(table, {
			fileName: buildReportExportFileName(
				PAYMENT_REPORT_EXPORT_NAME,
				this.request?.startDate,
				this.request?.endDate
			),
			format
		});
	}
}
