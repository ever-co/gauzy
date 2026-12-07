import { Component, OnInit, OnDestroy, AfterViewInit, Input, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { BehaviorSubject, combineLatest, of, Subject, switchMap, take } from 'rxjs';
import { distinctUntilChanged, filter, map, tap } from 'rxjs/operators';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import {
	DaterangepickerComponent as NgxDateRangePickerComponent,
	DaterangepickerDirective as DateRangePickerDirective,
	LocaleConfig
} from 'ngx-daterangepicker-material';
import moment from 'moment';
import { NbLayoutDirectionService } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { IDateRangePicker, IOrganization, ITimeLogFilters, WeekDaysEnum } from '@gauzy/contracts';
import {
	DEFAULT_DATE_PICKER_CONFIG,
	DateRangePickerBuilderService,
	IDatePickerConfig,
	NavigationService,
	OrganizationsService,
	SelectorBuilderService,
	Store,
	TimesheetFilterService
} from '@gauzy/ui-core/core';
import { TranslationBaseComponent } from '@gauzy/ui-core/i18n';
import { distinctUntilChange, isNotEmpty } from '@gauzy/ui-core/common';
import { Arrow } from './arrow/context/arrow.class';
import { Next, Previous } from './arrow/strategies';
import {
	buildPresetRanges,
	dayOfWeekAsString,
	isCustomDateRange,
	isPreviousRangeDisabled,
	keepRangeFromToday,
	PRESET_UNIT_OF_TIME,
	PRESET_UNITS_OF_TIME,
	selectUnitOfTime,
	toPickerDateRange,
	toPickerRange
} from './date-picker.utils';
import { DateRangeClicked, DateRanges, TimePeriod } from './date-picker.interface';
import { TimeZoneService } from '../../timesheet/gauzy-filters/timezone-filter';

@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ngx-date-range-picker',
	templateUrl: './date-range-picker.component.html',
	styleUrls: ['./date-range-picker.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class DateRangePickerComponent extends TranslationBaseComponent implements AfterViewInit, OnInit, OnDestroy {
	public picker: NgxDateRangePickerComponent;
	public organization: IOrganization;
	public maxDate: string;
	public minDate: string;
	public futureDateAllowed: boolean;
	public ranges: DateRanges; // Define ngx-daterangepicker-material range configuration
	private readonly dates$: BehaviorSubject<IDateRangePicker> = this._dateRangePickerBuilderService.dates$; // Default selected date picker ranges
	private readonly range$: Subject<IDateRangePicker> = new Subject(); // Local store date picker ranges

	/**
	 * The date picker configuration this picker has already applied. The config object is rebuilt
	 * once per route RESOLUTION, so a change of reference means "a new route settled", which is what
	 * separates a route-driven unit from an in-page one the user chose from the ranges menu.
	 */
	private _appliedDatePickerConfig: IDatePickerConfig | null = null;

	/** Re-positions the open panel whenever its size changes; see `ngAfterViewInit`. */
	private _panelResizeObserver: ResizeObserver | null = null;

	// Declaration of arrow variables
	private arrow: Arrow = new Arrow();
	private next: Next = new Next();
	private previous: Previous = new Previous();

	/**
	 * Which way the dropdown hangs off the input. The panel (~600px double
	 * calendar) is wider than the space between the input and the trailing
	 * viewport edge, so it must open TOWARD the canvas: the library aligns the
	 * panel's trailing edge to the input for 'left', mirrored under RTL. (The
	 * old -130%/-146% margin hack did the same job against a containing-block
	 * layout that no longer exists.)
	 */
	public get opens(): 'left' | 'right' {
		return this._directionService.isRtl() ? 'right' : 'left';
	}

	/**
	 * Locale configuration for the component.
	 * Defaults are:
	 * - displayFormat: 'DD.MM.YYYY'
	 * - format: 'DD.MM.YYYY'
	 * - direction: 'ltr'
	 */
	public locale: LocaleConfig = {
		displayFormat: 'DD.MM.YYYY', // Default display format
		format: 'DD.MM.YYYY', // Default format
		direction: 'ltr' // Default direction
	};

	/** ViewChild for the DateRangePickerDirective */
	@ViewChild(DateRangePickerDirective, { static: true }) public dateRangePickerDirective: DateRangePickerDirective;

	/**
	 * Determines whether to show or hide the arrows button.
	 * Defaults to showing the arrows.
	 */
	@Input() arrows: boolean = true;

	/**
	 * Indicates whether the date picker is locked.
	 */
	@Input() isLockDatePicker: boolean = false;

	/**
	 * Indicates whether the date picker is in single date selection mode.
	 */
	@Input() isSingleDatePicker: boolean = false;

	/**
	 * Indicates whether future dates are disabled in the date picker.
	 */
	@Input() isDisableFutureDatePicker: boolean = false;

	/**
	 * Indicates whether past dates are disabled in the date picker.
	 */
	@Input() isDisablePastDatePicker: boolean = false;

	/**
	 * The first day of the week.
	 */
	private _firstDayOfWeek: number = moment.localeData().firstDayOfWeek();
	@Input() set firstDayOfWeek(value: WeekDaysEnum) {
		// Accept zero (Sunday) as a valid value
		if (value !== null && value !== undefined) {
			this._firstDayOfWeek = dayOfWeekAsString(value);
		} else {
			// Default to locale's first day of the week if value is null or undefined
			this._firstDayOfWeek = moment.localeData().firstDayOfWeek();
		}
		this.locale.firstDay = this.translateService.getCurrentLang()?.split('-')[0] === 'fa' ? 6 : this._firstDayOfWeek;
	}
	get firstDayOfWeek(): number {
		return this._firstDayOfWeek;
	}

	/**
	 * The time zone to be used.
	 * Defaults to the user's local time zone.
	 */
	private _timeZone: string = moment.tz.guess();
	@Input() set timeZone(value: string | null | undefined) {
		// Update the time zone if a valid value is provided
		if (value) {
			this._timeZone = value;
		}

		// Get the date picker configuration
		const datePickerConfig = this._dateRangePickerBuilderService.datePickerConfig;
		// Update the date picker based on the current settings
		const selectorDates = this.getSelectorDates();
		// If the date picker is set to save date range, save the selected date range
		if (datePickerConfig.isSaveDatePicker) {
			this.onSavingFilter(selectorDates);
		} else {
			this.selectedDateRange = selectorDates;
			this.rangePicker = { ...selectorDates }; // Ensure consistency between selectedDateRange and rangePicker
		}
	}
	get timeZone(): string {
		return this._timeZone;
	}

	/**
	 * Dynamic unit of time for date operations.
	 * Defaults to the configuration's unit of time if not provided.
	 */
	private _unitOfTime: moment.unitOfTime.Base = DEFAULT_DATE_PICKER_CONFIG.unitOfTime;
	@Input() set unitOfTime(value: moment.unitOfTime.Base | null | undefined) {
		// Update _unitOfTime if a valid value is provided; otherwise, use default
		if (value !== null && value !== undefined) {
			this._unitOfTime = value;
		} else {
			this._unitOfTime = DEFAULT_DATE_PICKER_CONFIG.unitOfTime;
		}

		// Get the date picker configuration
		const datePickerConfig = this._dateRangePickerBuilderService.datePickerConfig;
		// Update the date picker based on the current settings
		const selectorDates = this.getSelectorDates();
		// If the date picker is set to save date range, save the selected date range
		if (datePickerConfig.isSaveDatePicker) {
			this.onSavingFilter(selectorDates);
		} else {
			this.selectedDateRange = selectorDates;
			this.rangePicker = { ...selectorDates }; // Ensure consistency between selectedDateRange and rangePicker
		}
	}
	get unitOfTime(): moment.unitOfTime.Base {
		return this._unitOfTime;
	}

	/**
	 * Getter and Setter for dynamic selected date range.
	 */
	private _selectedDateRange: IDateRangePicker;
	@Input() set selectedDateRange(range: IDateRangePicker) {
		// `[(ngModel)]` also lands here with the library's own dayjs objects; see `toPickerDateRange`.
		range = toPickerDateRange(range);
		if (isNotEmpty(range)) {
			// Get the date picker configuration
			const datePickerConfig = this._dateRangePickerBuilderService.datePickerConfig;
			// If the current route has timesheet filter save state
			if (datePickerConfig.isSaveDatePicker) {
				this._timesheetFilterService.filter = {
					...this._timesheetFilterService.filter,
					...range
				};
			}
			this._selectedDateRange = range;
			this.range$.next(range);

			// Check if the date selector exists
			if (this._selectorBuilderService.getSelectors().date) {
				// Updates the query parameters of the current route without navigating away
				this.navigateWithQueryParams();
			}
		}
	}
	get selectedDateRange(): IDateRangePicker {
		return this._selectedDateRange;
	}

	/**
	 * Getter and Setter for the dynamic selected internal date range.
	 */
	private _rangePicker: IDateRangePicker;
	public get rangePicker(): IDateRangePicker {
		return this._rangePicker;
	}
	public set rangePicker(range: IDateRangePicker) {
		if (isNotEmpty(range)) {
			this._rangePicker = range;
		}
	}

	constructor(
		public readonly translateService: TranslateService,
		private readonly _route: ActivatedRoute,
		private readonly _store: Store,
		private readonly _organizationService: OrganizationsService,
		private readonly _dateRangePickerBuilderService: DateRangePickerBuilderService,
		private readonly _timesheetFilterService: TimesheetFilterService,
		private readonly _navigationService: NavigationService,
		private readonly _selectorBuilderService: SelectorBuilderService,
		private readonly _timeZoneService: TimeZoneService,
		private readonly _directionService: NbLayoutDirectionService
	) {
		super(translateService);
	}

	private updateLocale(language: string): void {
		const languageCode = (language || 'en').split('-')[0].toLowerCase();
		const isPersian = languageCode === 'fa';
		const isRtl = ['fa', 'ar', 'he'].includes(languageCode);
		const format = isPersian ? 'YYYY/MM/DD' : this.locale.format || 'DD.MM.YYYY';

		this.locale = {
			...this.locale,
			direction: isRtl ? 'rtl' : 'ltr',
			format,
			displayFormat: format,
			separator: isPersian ? ' تا ' : ' - ',
			applyLabel: isPersian ? 'اعمال' : 'Apply',
			cancelLabel: isPersian ? 'انصراف' : 'Cancel',
			clearLabel: isPersian ? 'پاک کردن' : 'Clear',
			customRangeLabel: isPersian ? 'بازه سفارشی' : 'Custom range',
			weekLabel: isPersian ? 'هفته' : 'W',
			firstDay: isPersian ? 6 : this._firstDayOfWeek
		};
	}

	ngOnInit(): void {
		this.updateLocale(this.translateService.getCurrentLang() ?? 'en');
		this.translateService.onLangChange
			.pipe(tap(({ lang }) => this.updateLocale(lang)), untilDestroyed(this))
			.subscribe();

		const storeOrganization$ = this._store.selectedOrganization$;
		const storeDatePickerConfig$ = this._dateRangePickerBuilderService.datePickerConfig$;
		// This pipeline consumes ONLY `unit_of_time` from the query string. The raw
		// queryParams stream re-emits on every date/org/team write the picker itself
		// issues through the router (replaceState never made it emit), and each
		// emission costs an organization round-trip plus a re-derivation — narrow +
		// distinct so only an actual unit change (or the first load) wakes it.
		//
		// This is the IN-PAGE signal only: it carries a unit the user chose from the
		// ranges menu between two route resolutions. The authority on what unit a
		// route runs at is the resolved date picker config — see the tap below.
		const queryParamsUnitOfTime$ = this._route.queryParams.pipe(
			map((params) => params['unit_of_time'] as moment.unitOfTime.Base | undefined),
			distinctUntilChanged()
		);

		// Subscribe to the timeZone$ observable
		const timeZone$ = this._timeZoneService.timeZone$.pipe(
			filter((timeZone: string) => !!timeZone),
			tap((timeZone: string) => (this.timeZone = timeZone)),
			tap((timeZone) => {
				// Get the set of US timezones
				const usTimeZones = new Set(moment.tz.zonesForCountry('US'));
				// Determine the date format based on the timezone
				const format = usTimeZones.has(timeZone) ? 'MM.DD.YYYY' : 'DD.MM.YYYY';
				// Update the locale configuration with the new format
				this.locale.displayFormat = format;
				this.locale.format = format;
			})
		);

		// Build the preset menu as soon as the route's config is known. The pipeline below rebuilds it
		// too, but only after an organization round-trip: until that answered (seconds on a slow API)
		// the panel opened EMPTY, the library positioned it from that 8px box, and it landed off the
		// right edge of the screen — to the user it opened and closed again.
		storeDatePickerConfig$
			.pipe(
				filter((datePickerConfig) => !!datePickerConfig),
				tap(({ isLockDatePicker, unitOfTime }) => {
					this.isLockDatePicker = isLockDatePicker;
					this.createDateRangeMenus(unitOfTime);
				}),
				untilDestroyed(this)
			)
			.subscribe();

		combineLatest([storeOrganization$, storeDatePickerConfig$, queryParamsUnitOfTime$, timeZone$])
			.pipe(
				filter(([organization, datePickerConfig]) => !!organization && !!datePickerConfig),
				switchMap(([organization, datePickerConfig, unitOfTimeFromQuery, timeZone]) =>
					combineLatest([
						this._organizationService.getById(organization.id, [], {
							id: true,
							futureDateAllowed: true,
							timeZone: true,
							startWeekOn: true
						}),
						of(datePickerConfig),
						of(unitOfTimeFromQuery), // Emit the narrowed unit as part of the inner observable
						of(timeZone)
					])
				),
				tap(([organization, datePickerConfig, unitOfTimeFromQuery, timeZone]) => {
					this.organization = organization; // Update the organization
					this.futureDateAllowed = organization.futureDateAllowed; // Update the future date allowed
					this.timeZone = timeZone; // Update the time zone

					const { isLockDatePicker } = datePickerConfig;
					const { isSingleDatePicker, isDisableFutureDate, isDisablePastDate } = datePickerConfig;

					this.isDisableFutureDatePicker = isDisableFutureDate;
					this.isDisablePastDatePicker = isDisablePastDate;
					this.isLockDatePicker = isLockDatePicker;
					this.isSingleDatePicker = isSingleDatePicker;

					// Reference equality: the config object is rebuilt once per route RESOLUTION,
					// so this separates "a new route settled" from an organization or timezone
					// re-emission of the same one. `selectUnitOfTime` holds the precedence rule
					// and the reasoning behind it, and is unit-tested on its own.
					const isNewRouteConfig = datePickerConfig !== this._appliedDatePickerConfig;
					this._appliedDatePickerConfig = datePickerConfig;

					const nextUnitOfTime = selectUnitOfTime({
						isNewRouteConfig,
						routeUnitOfTime: datePickerConfig.unitOfTime,
						queryUnitOfTime: unitOfTimeFromQuery,
						currentUnitOfTime: this.unitOfTime
					});

					if (nextUnitOfTime) {
						this.unitOfTime = nextUnitOfTime;
					}
				}),
				tap(() => {
					this.setPastStrategy();
					this.setFutureStrategy();
					// After the strategies: the presets keep within the `minDate` and `maxDate` they settle.
					this.createDateRangeMenus();
				}),
				untilDestroyed(this)
			)
			.subscribe();
	}

	ngAfterViewInit() {
		this.range$
			.pipe(
				distinctUntilChange(),
				tap((range: IDateRangePicker) => {
					this._dateRangePickerBuilderService.selectedDateRange = range;
				}),
				untilDestroyed(this)
			)
			.subscribe();

		// The library positions the panel ONCE, on a timer after opening, from the panel's width at
		// that moment. Its calendars only take up space once the panel carries `shown`
		// (`.md-drppicker.shown .calendar { display: block }`), and when the timer beats the render
		// that applies it — seen in WebKit, and from the keyboard — it measures the 118px preset list
		// alone and the panel lands past the right edge of the screen. Re-position on every size
		// change while open instead; the observer runs before paint, so the panel never shows misplaced.
		const picker = this.dateRangePickerDirective?.picker;
		const panel = picker?.pickerContainer?.nativeElement;
		if (panel && typeof ResizeObserver !== 'undefined') {
			this._panelResizeObserver = new ResizeObserver(() => {
				if (picker.isShown) {
					this.dateRangePickerDirective.setPosition();
				}
			});
			this._panelResizeObserver.observe(panel);
		}
	}

	/**
	 * Creates the date range translated menus based on the current configuration.
	 *
	 * @param unitOfTime The unit a locked picker offers; defaults to the picker's current unit.
	 */
	createDateRangeMenus(unitOfTime: moment.unitOfTime.Base = this.unitOfTime): void {
		// A locked picker offers only its own unit; an unlocked one every unit with presets, year included.
		const units = this.isLockDatePicker ? [unitOfTime] : PRESET_UNITS_OF_TIME;

		// Where future dates are disallowed, `setFutureStrategy` has set `maxDate` to today: presets end there.
		// Where past dates are, `setPastStrategy` has set `minDate` to today: presets start there, and the
		// ones already over ("Yesterday", "Last Year", …) are not offered.
		this.ranges = buildPresetRanges(
			units,
			moment(),
			this.maxDate ? moment(this.maxDate) : null,
			this.minDate ? moment(this.minDate) : null
		);
	}

	/**
	 * Updates the maximum selectable date based on the future date strategy.
	 * If future dates are allowed, `maxDate` is set to `null` (no maximum limit).
	 * If future dates are disallowed, `maxDate` is set to today.
	 * Additionally, if the selected end date is in the future, it is adjusted to today.
	 */
	private setFutureStrategy(): void {
		if (this.hasFutureStrategy()) {
			// Future dates are allowed; no maximum date limit
			this.maxDate = null;
		} else {
			// Future dates are disallowed; set maxDate to today
			const today = moment();
			this.maxDate = today.format();

			// If the selected end date is today or in the future, adjust it to today
			if (this.isSameOrAfterDay(this.selectedDateRange.endDate)) {
				this.selectedDateRange = {
					...this.selectedDateRange,
					endDate: today.toDate()
				};
			}
		}
	}

	/**
	 * Updates the minimum selectable date based on the past date strategy.
	 * If past dates are disallowed, `minDate` is set to today.
	 * If past dates are allowed, `minDate` is set to `null` (no minimum limit).
	 */
	private setPastStrategy(): void {
		if (this.hasPastStrategy()) {
			// Past dates are disallowed; set minDate to today
			this.minDate = moment().format();
		} else {
			// Past dates are allowed; no minimum date limit
			this.minDate = null;
		}
	}

	/**
	 * Advances the selected date range to the next period if not disabled.
	 * Updates the selected date range and synchronizes the range picker.
	 * Also updates the query parameters without navigating away.
	 */
	async nextRange(): Promise<void> {
		if (this.isNextDisabled()) {
			return;
		}

		// Set the strategy to 'next' on the arrow object
		this.arrow.setStrategy(this.next);

		// Execute the strategy to get the next range
		const nextRange = this.arrow.execute(this.rangePicker, this.unitOfTime);

		// Update the selected date range and ensure consistency with the range picker
		this.selectedDateRange = { ...nextRange };
		this.rangePicker = { ...nextRange };

		// Update future strategy settings if necessary
		this.setFutureStrategy();
	}

	/**
	 * Moves the selected date range to the previous period.
	 * Updates the selected date range and synchronizes the range picker.
	 * Also updates the query parameters without navigating away.
	 */
	previousRange(): void {
		if (this.isPreviousDisabled()) {
			return;
		}

		// Set the strategy to 'previous' on the arrow object
		this.arrow.setStrategy(this.previous);

		// Execute the strategy to get the previous range; where past dates are disallowed, it starts today at the earliest
		const previousRange = keepRangeFromToday(
			this.arrow.execute(this.rangePicker, this.unitOfTime),
			this.hasPastStrategy()
		);

		// Update the selected date range and ensure consistency with the range picker
		this.selectedDateRange = { ...previousRange };
		this.rangePicker = { ...previousRange };
	}

	/**
	 * Determines whether the "Previous" button should be disabled: where past dates are disallowed, once the
	 * selected range starts today (see `isPreviousRangeDisabled`).
	 */
	isPreviousDisabled(): boolean {
		return isPreviousRangeDisabled(this.selectedDateRange, this.hasPastStrategy());
	}

	/**
	 * Determines whether the "Next" button should be disabled.
	 * The "Next" button is disabled if:
	 * - There is no selected date range.
	 * - The selected date range lacks a start or end date.
	 * - There is no future strategy available and the end date is today or in the past.
	 *
	 * @returns {boolean} True if the Next Button should be disabled, false otherwise.
	 */
	isNextDisabled(): boolean {
		// Check if selectedDateRange, startDate, and endDate are all defined
		if (!this.selectedDateRange?.startDate || !this.selectedDateRange?.endDate) {
			return true;
		}

		// Determine if there is no future strategy and the end date is today or after
		return !this.hasFutureStrategy() && this.isSameOrAfterDay(this.selectedDateRange.endDate);
	}

	/**
	 * Listens to the date update event from ngx-daterangepicker-material.
	 * Updates the selected date range and synchronizes the range picker.
	 * Also updates the query parameters without navigating away.
	 *
	 * @param event - The updated time period.
	 */
	onDatesUpdated(event: TimePeriod): void {
		if (!this.dateRangePickerDirective) {
			return;
		}

		// The library's dates carry the picked days in their wall-clock fields; read them as local days.
		// (Subtracting the UTC offset, as for the 6.x library, moved 22.x dates by a day: see `toPickerRange`.)
		const pickedRange = toPickerRange(event, this.isLockDatePicker, this.unitOfTime);

		// Return early if either date is missing
		if (!pickedRange) {
			return;
		}

		const { startDate: startMoment, endDate: endMoment } = pickedRange;

		// Construct the range object directly
		const range: IDateRangePicker = {
			startDate: startMoment.toDate(),
			endDate: endMoment.toDate(),
			isCustomDate: this.isCustomDate({ startDate: startMoment, endDate: endMoment })
		};

		// Update the selected date range and ensure consistency with the range picker
		this.selectedDateRange = { ...range };
		this.rangePicker = { ...range };
	}

	/**
	 * Handles the range click event from ngx-daterangepicker-material.
	 * Updates the `unitOfTime` based on the selected range label.
	 *
	 * @param {DateRangeClicked} range - The clicked range object.
	 */
	rangeClicked(range: DateRangeClicked) {
		const unitOfTime = PRESET_UNIT_OF_TIME[range.label];
		if (unitOfTime) {
			this.unitOfTime = unitOfTime;
		} else {
			console.warn(`Unrecognized range label: ${range.label}`);
		}
	}

	/**
	 * Determines if the provided date range is a custom date range,
	 * meaning it does not match any predefined ranges.
	 *
	 * @param dateRange - The date range to check.
	 * @returns True if the date range is custom, false otherwise.
	 */
	isCustomDate(dateRange: { startDate: moment.Moment; endDate: moment.Moment }): boolean {
		return isCustomDateRange(dateRange, this.dateRangePickerDirective?.ranges, this.isLockDatePicker);
	}

	/**
	 * Saves the selected date range to the timesheet filter service and updates the query parameters.
	 *
	 * @param range - The selected date range.
	 */
	onSavingFilter(range: IDateRangePicker): void {
		const datePickerConfig = this._dateRangePickerBuilderService.datePickerConfig;

		// Proceed only if saving the date picker is enabled
		if (!datePickerConfig.isSaveDatePicker) {
			return;
		}

		// Subscribe to the filter$ Observable and take the first emitted value
		this._timesheetFilterService.filter$
			.pipe(take(1), untilDestroyed(this))
			.subscribe((filters: ITimeLogFilters) => {
				// Use the startDate from filters if available; otherwise, use the startDate from the range parameter
				const startDate = filters.startDate || range.startDate;

				// Determine if future dates are allowed
				const hasFutureStrategy = this.hasFutureStrategy();

				// Calculate the date based on the future strategy and the start date
				const dateMoment =
					!hasFutureStrategy && this.isSameOrAfterDay(startDate) ? moment() : moment(startDate);

				// Get the start and end of the unit of time (e.g., day, week, month)
				const start = dateMoment.clone().startOf(this.unitOfTime);
				const end = dateMoment.clone().endOf(this.unitOfTime);

				// Update the selected date range and ensure consistency with the range picker
				this.selectedDateRange = {
					startDate: start.toDate(),
					endDate: end.toDate(),
					isCustomDate: this.isCustomDate({ startDate: start, endDate: end })
				};
				this.rangePicker = { ...this.selectedDateRange }; // Ensure consistency between selectedDateRange and rangePicker
			});
	}

	/**
	 * Checks if the provided date is the same as or after today.
	 *
	 * @param date - The date to compare.
	 * @returns True if the date is today or in the future, false otherwise.
	 */
	isSameOrAfterDay(date: string | Date): boolean {
		return moment(date).isSameOrAfter(moment(), 'day');
	}

	/**
	 * Determines whether future dates are allowed based on the current strategy.
	 *
	 * @returns True if future dates are allowed, false otherwise.
	 */
	private hasFutureStrategy(): boolean {
		return !this.isDisableFutureDatePicker && this.futureDateAllowed;
	}

	/**
	 * Determines whether past dates are disallowed based on the current strategy.
	 *
	 * @returns True if past dates are disallowed, false otherwise.
	 */
	private hasPastStrategy(): boolean {
		return this.isDisablePastDatePicker;
	}

	/**
	 * Opens the date picker when anywhere in the control is clicked, except the arrow buttons.
	 * The calendar button also lands here from the keyboard: Enter/Space fire its click.
	 *
	 * @param event - The mouse event triggered by clicking the control.
	 */
	openDatepicker(event: MouseEvent): void {
		const target = event.target as HTMLElement;

		// The arrows step the range; they must not open the panel too.
		if (target.closest('button:not(.calendar-trigger)')) {
			return;
		}

		if (!this.dateRangePickerDirective) {
			console.warn('DateRangePickerDirective is not initialized.');
			return;
		}

		// The <input> opens the panel itself, and the directive counts it as inside.
		if (target instanceof HTMLInputElement) {
			return;
		}

		// The directive closes the panel on any document click outside its <input>, and the rest of
		// this control sits outside it: left to bubble, the same click opened the panel and closed it
		// again before it ever painted. Stop it here so opening is the only thing that click does.
		event.stopPropagation();
		this.dateRangePickerDirective.open(event);
	}

	/**
	 * Keyboard counterpart of `openDatepicker`: Enter or ArrowDown in the date input opens the picker,
	 * which the library itself only does on a pointer click. The buttons are left alone — Enter/Space
	 * already fire their click (the calendar button's lands in `openDatepicker`).
	 *
	 * @param event - The keydown event bubbling up from inside the control.
	 */
	onControlKeydown(event: KeyboardEvent): void {
		if (!(event.target instanceof HTMLInputElement)) {
			return;
		}

		// An IME (Japanese, Chinese, Korean…) uses Enter to commit the composed text; that key belongs
		// to the composition, not to us. Safari sends the committing keydown with `isComposing` already
		// false, so its 229 keyCode ("IME is processing") is the only reliable signal there.
		if (event.isComposing || event.keyCode === 229) {
			return;
		}

		if (event.key !== 'Enter' && event.key !== 'ArrowDown') {
			return;
		}

		event.preventDefault();
		this.dateRangePickerDirective?.open(event);
	}

	/**
	 * Retrieves the default date range picker configuration from the dates BehaviorSubject.
	 *
	 * @returns The default date range picker configuration.
	 */
	private getSelectorDates(): IDateRangePicker {
		const { startDate, endDate, isCustomDate } = this.dates$.getValue();

		return {
			startDate: moment(startDate).toDate(),
			endDate: moment(endDate).toDate(),
			isCustomDate: isCustomDate ?? false
		};
	}

	/**
	 * Navigates to the current route with specified query parameters, while preserving existing ones.
	 *
	 * @param queryParams The query parameters to be attached.
	 */
	async navigateWithQueryParams(): Promise<void> {
		const selectors = this._selectorBuilderService.getSelectors();

		// Check if the date selector exists
		if (selectors.date) {
			const { startDate, endDate, isCustomDate } = this.selectedDateRange;

			// Create new moment objects for formatted dates to avoid mutation
			const formattedStartDate = moment(startDate).clone().format('YYYY-MM-DD');
			const formattedEndDate = moment(endDate).clone().format('YYYY-MM-DD');

			// Updates the query parameters of the current route without navigating away.
			await this._navigationService.updateQueryParams({
				date: formattedStartDate,
				date_end: formattedEndDate,
				unit_of_time: this.unitOfTime,
				is_custom_date: isCustomDate
			});
		}
	}

	ngOnDestroy(): void {
		this._panelResizeObserver?.disconnect();
	}
}
