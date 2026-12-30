import { Component, Input, EventEmitter, Output, OnInit, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { ICandidateInterview } from '@gauzy/contracts';
import { TranslationBaseComponent } from '@gauzy/ui-core/i18n';
import { TranslateService } from '@ngx-translate/core';
import { panelVerdictCount } from '@gauzy/ui-core/shared';

@Component({
	selector: 'ga-interview-actions',
	template: `
		<div class="update">
			<div class="badges">
				@if (isPastInterview(rowData)) {
				<div class="badge badge-primary">
					{{ 'CANDIDATES_PAGE.MANAGE_INTERVIEWS.PAST' | translate }}
				</div>
				} @if (rowData.isArchived && rowData.showArchive) {
				<div class="badge badge-warning">
					{{ 'CANDIDATES_PAGE.ARCHIVED' | translate }}
				</div>
				}
			</div>
			<span class="title"> updated: </span>
			<span class="title">
				{{ $safeNavigationMigration(rowData?.updatedAt) | date : 'short' }}
			</span>
			@if (!rowData.hideActions) {
			<div class="btn">
				@if (isPastInterview(rowData)) {
				<nb-icon
					(click)="addFeedback()"
					nbTooltip="{{ 'CANDIDATES_PAGE.MANAGE_INTERVIEWS.ADD_FEEDBACK' | translate }}
					{{ panelVerdictCount(rowData) }}"
					nbTooltipPlacement="top"
					icon="message-square-outline"
					class="icons enabled"
				></nb-icon>
				} @else {
				<nb-icon
					nbTooltip="{{ 'CANDIDATES_PAGE.MANAGE_INTERVIEWS.ADD_FEEDBACK' | translate }} "
					nbTooltipPlacement="top"
					icon="message-square-outline"
					class="icons disabled"
				></nb-icon>
				}
				<nb-icon
					(click)="editInterview()"
					icon="edit-outline"
					nbTooltip="{{ 'CANDIDATES_PAGE.MANAGE_INTERVIEWS.EDIT' | translate }}"
					nbTooltipPlacement="top"
					class="icons ml-2"
					[class.enabled]="!isPastInterview(rowData)"
					[class.disabled]="isPastInterview(rowData)"
				>
				</nb-icon>
				@if (rowData.showArchive) {
				<nb-icon
					(click)="archive()"
					nbTooltip="{{ 'CANDIDATES_PAGE.MANAGE_INTERVIEWS.ARCHIVE' | translate }}"
					nbTooltipPlacement="top"
					icon="archive-outline"
					class="icons ml-2"
					[class.enabled]="!rowData.isArchived"
					[class.disabled]="rowData.isArchived"
				></nb-icon>
				}
				<nb-icon
					(click)="removeInterview()"
					icon="close"
					class="icons ml-2"
					nbTooltip="{{ 'CANDIDATES_PAGE.MANAGE_INTERVIEWS.DELETE' | translate }}"
					nbTooltipPlacement="top"
					[class.enabled]="!isPastInterview(rowData)"
					[class.disabled]="isPastInterview(rowData)"
				></nb-icon>
			</div>
			}
		</div>
	`,
	styles: [
		`
			.badge-warning {
				background-color: #fa0;
			}
			.badges {
				display: flex;
				justify-content: space-between;
				align-items: center;
			}
			.badge-primary {
				background-color: #0095ff;
			}
			.badge {
				text-align: center;
				padding: 4px 8px;
				font-size: 12px;
				font-weight: 600;
				line-height: 15px;
				letter-spacing: 0em;
				text-align: left;
			}
			.update {
				display: flex;
				flex-direction: column;
				justify-content: center;
				align-items: flex-start;
			}
			.title {
				color: #8f9bb3;
				font-size: 12px;
			}
			.icons {
				font-size: 1.3rem;
				cursor: pointer !important;
			}
			.enabled {
				color: #222b45 !important;
			}
			.icons:active {
				transform: translateY(2px);
			}
			.disabled {
				color: rgba(143, 155, 179, 0.48) !important;
			}
			.btn {
				display: flex;
				flex-direction: row;
				justify-content: space-between;
				align-items: center;
			}
		`
	],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class InterviewActionsTableComponent extends TranslationBaseComponent implements OnInit, OnDestroy {
	@Input() rowData: any;
	@Output() updateResult = new EventEmitter<any>();

	/** The verdicts over the interviewers, `(1/2)`, or nothing when the verdicts were not loaded (no ORG_CANDIDATES_VIEW). */
	readonly panelVerdictCount = panelVerdictCount;

	constructor(public readonly translateService: TranslateService) {
		super(translateService);
	}

	ngOnInit() {}
	ngOnDestroy() {}

	isPastInterview(interview: ICandidateInterview) {
		const now = new Date().getTime();
		if (new Date(interview.startTime).getTime() > now) {
			return false;
		} else {
			return true;
		}
	}

	removeInterview() {
		if (this.isPastInterview(this.rowData)) {
			return;
		}
		const params = {
			type: 'remove',
			data: this.rowData
		};
		this.updateResult.emit(params);
	}

	archive() {
		// Enabled if !rowData.isArchived
		if (this.rowData.isArchived) {
			return;
		}
		const params = {
			type: 'archive',
			data: this.rowData
		};
		this.updateResult.emit(params);
	}

	addFeedback() {
		// Only allow feedback on past interviews
		if (!this.isPastInterview(this.rowData)) {
			return;
		}
		const params = {
			type: 'feedback',
			data: this.rowData
		};
		this.updateResult.emit(params);
	}

	editInterview() {
		if (this.isPastInterview(this.rowData)) {
			return;
		}
		const params = {
			type: 'edit',
			data: this.rowData
		};
		this.updateResult.emit(params);
	}
}
