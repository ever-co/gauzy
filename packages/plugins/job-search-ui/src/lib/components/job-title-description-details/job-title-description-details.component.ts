import { CurrencyPipe } from '@angular/common';
import { Component, EventEmitter, Input, Output, ChangeDetectionStrategy } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { IVisibilityJobPostInput } from '@gauzy/contracts';
import { toHttpUrl } from '@gauzy/ui-core/common';
import { TranslationBaseComponent } from '@gauzy/ui-core/i18n';

@Component({
    selector: 'job-title-description-details',
    templateUrl: './job-title-description-details.component.html',
    styleUrls: ['./job-title-description-details.component.scss'],
    providers: [CurrencyPipe],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class JobTitleDescriptionDetailsComponent extends TranslationBaseComponent {
	constructor(translateService: TranslateService) {
		super(translateService);
	}

	@Input() rowData: any;
	@Input() hideJobIcon: boolean = true;

	value: string | number;

	@Output() hideJobEvent: EventEmitter<any> = new EventEmitter<any>();

	/**
	 * Icon with link to Job Post
	 *
	 * @returns
	 */
	public openJob() {
		if (!this.rowData) {
			return;
		}
		const url = toHttpUrl(this.rowData.jobPost?.url);
		if (url) {
			window.open(url.href, '_blank');
		}
	}

	/**
	 * Updates job visibility
	 *
	 */
	public async hideJob(event: Event) {
		const { employeeId, providerCode, providerJobId } = this.rowData;
		this.hideJobEvent.emit({
			hide: true,
			employeeId,
			providerCode,
			providerJobId
		} as IVisibilityJobPostInput);
	}
}
