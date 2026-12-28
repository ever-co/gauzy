import { AfterViewInit, ChangeDetectorRef, Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { FormControl, FormGroup, ValidatorFn, Validators } from '@angular/forms';
import { NbCalendarRange, NbDialogRef } from '@nebular/theme';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import * as moment from 'moment';
import {
	HUBSTAFF_SYNC_OPTION_LIMITS,
	HubstaffSyncMode,
	IDateRangeActivityFilter,
	IHubstaffSyncOptionsInput,
	IHubstaffSyncState,
	IntegrationEntity
} from '@gauzy/contracts';
import { HubstaffService } from '@gauzy/ui-core/core';

/** What the dialog closes with when its settings are to be saved: the sync options with them, where they are offered. */
export interface ISettingsDialogResult {
	syncOptions?: IHubstaffSyncOptionsInput;
}

/** A whole number within the limits the server holds an option to. */
const withinLimits = ({ min, max }: { min: number; max: number }): ValidatorFn[] => [
	Validators.required,
	Validators.min(min),
	Validators.max(max),
	Validators.pattern(/^\d+$/)
];

@Component({
    selector: 'ngx-hubstaff-settings-dialog',
    templateUrl: './settings-dialog.component.html',
    styleUrls: ['./settings-dialog.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class SettingsDialogComponent implements OnInit, AfterViewInit {
	entitiesToSync$: Observable<any> = this._hubstaffService.entitiesToSync$;
	expandOptions: boolean;
	displayDate: string;
	maxDate: Date = new Date();
	minDate: Date = new Date(moment().subtract(6, 'months').format('YYYY-MM-DD'));
	defaultRange$: Observable<IDateRangeActivityFilter>;
	IntegrationEntity = IntegrationEntity;

	/** Set by the page. With sync runs on, the days of the time imported are chosen when a run is started, not here. */
	syncRunsEnabled = false;
	/** The connection's sync options, to change them here; none when they are not offered. */
	syncState: IHubstaffSyncState | null = null;

	readonly HubstaffSyncMode = HubstaffSyncMode;
	readonly limits = HUBSTAFF_SYNC_OPTION_LIMITS;
	readonly optionsForm = new FormGroup({
		syncMode: new FormControl(HubstaffSyncMode.RANGE, { nonNullable: true }),
		updateMarginHours: new FormControl<number>(this.limits.updateMarginHours.default, {
			nonNullable: true,
			validators: withinLimits(this.limits.updateMarginHours)
		}),
		fullRunEveryDays: new FormControl<number>(this.limits.fullRunEveryDays.default, {
			nonNullable: true,
			validators: withinLimits(this.limits.fullRunEveryDays)
		})
	});

	constructor(
		private readonly _dialogRef: NbDialogRef<SettingsDialogComponent>,
		private readonly _cdRef: ChangeDetectorRef,
		private readonly _hubstaffService: HubstaffService
	) {}

	ngOnInit() {
		if (this.syncState) {
			const { syncMode, updateMarginHours, fullRunEveryDays } = this.syncState;
			this.optionsForm.setValue({ syncMode, updateMarginHours, fullRunEveryDays });
		}
		this.defaultRange$ = this._hubstaffService.dateRangeActivity$.pipe(
			tap((displayDate: IDateRangeActivityFilter) => {
				this.expandOptions = false;
				const { start, end } = displayDate;
				this.displayDate = `${moment(start).format('MMM D, YYYY')} - ${moment(end).format('MMM D, YYYY')}`;
			})
		);
	}

	ngAfterViewInit(): void {
		this._cdRef.detectChanges();
	}

	/**
	 * Closes the dialog and returns a result.
	 *
	 * @param result The data to return when closing the dialog.
	 */
	closeDialog(result?: any) {
		// Closes the dialog and passes the result back to the calling component
		this._dialogRef.close(result);
	}

	/** Whether the run options of "changes since the last run" are asked: they mean nothing to the other mode. */
	get readsChanges(): boolean {
		return this.optionsForm.controls.syncMode.value === HubstaffSyncMode.CHANGES;
	}

	/** Whether an option is out of its limits. */
	isOutOfLimits(name: 'updateMarginHours' | 'fullRunEveryDays'): boolean {
		return this.readsChanges && this.optionsForm.controls[name].invalid;
	}

	/** Closes the dialog for its settings to be saved; not while a sync option is out of its limits. */
	save(): void {
		if (!this.syncState) {
			this.closeDialog(true);
			return;
		}
		if (this.isOutOfLimits('updateMarginHours') || this.isOutOfLimits('fullRunEveryDays')) {
			return;
		}
		const { syncMode, updateMarginHours, fullRunEveryDays } = this.optionsForm.getRawValue();
		const result: ISettingsDialogResult = {
			syncOptions: this.readsChanges
				? { syncMode, updateMarginHours: Number(updateMarginHours), fullRunEveryDays: Number(fullRunEveryDays) }
				: { syncMode }
		};
		this.closeDialog(result);
	}

	/**
	 * Handles the date range change event from the date picker.
	 * Converts the NbCalendarRange into IDateRangeActivityFilter if both start and end dates are present.
	 *
	 * @param dateRange The date range object emitted by NbCalendarRange, containing start and end dates.
	 */
	onDateChange(dateRange: NbCalendarRange<any>) {
		// Ensure both start and end dates are defined
		if (dateRange.start && dateRange.end) {
			// Construct the IDateRangeActivityFilter object
			const dateRangeActivityFilter: IDateRangeActivityFilter = {
				start: dateRange.start,
				end: dateRange.end
			};

			// Call the service to set the activity date range
			this._hubstaffService.setActivityDateRange(dateRangeActivityFilter);
		}
	}
}
