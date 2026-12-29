import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { caseList } from '../../common/case-list';
import { sumQuantities } from '../../common/decimal';
import { reasonLabels, reasonsOf } from '../../common/reason-labels';
import { IOrderReturn, ORDER_RETURN_STATUSES } from '../../models/returns.model';
import { RETURNS_LINK } from '../../returns-ui.constants';
import { ReturnsApiService } from '../../services/returns-api.service';
import { ReturnsFormatService } from '../../services/returns-format.service';
import { ReturnsFilterComponent } from '../shared/returns-filter.component';
import { ReturnsNoticeComponent } from '../shared/returns-notice.component';
import { ReturnsPagerComponent } from '../shared/returns-pager.component';
import { ReturnsStatusComponent } from '../shared/returns-status.component';

/** Sales → Returns: what customers send back, newest first, with how much of it has arrived. */
@Component({
	selector: 'ngx-returns-list',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		ReturnsFilterComponent,
		ReturnsNoticeComponent,
		ReturnsPagerComponent,
		ReturnsStatusComponent,
		RouterLink,
		TranslatePipe
	],
	templateUrl: './returns-list.component.html',
	styleUrl: '../../styles/returns.scss'
})
export class ReturnsListComponent {
	private readonly api = inject(ReturnsApiService);
	protected readonly format = inject(ReturnsFormatService);

	protected readonly home = RETURNS_LINK;
	protected readonly statuses = ORDER_RETURN_STATUSES;
	protected readonly list = caseList<IOrderReturn>((query) => this.api.returns(query));
	private readonly labels = reasonLabels();

	/** How many units arrived, sound or damaged, of how many were asked back. */
	protected progress(record: IOrderReturn): { received: string; total: string } {
		const lines = record.lines ?? [];
		return {
			received: this.format.quantity(
				sumQuantities(lines.flatMap((line) => [line.receivedQuantity, line.damagedQuantity]))
			),
			total: this.format.quantity(sumQuantities(lines.map((line) => line.quantity)))
		};
	}

	protected reasons(record: IOrderReturn): string {
		return reasonsOf(record, this.labels());
	}
}
