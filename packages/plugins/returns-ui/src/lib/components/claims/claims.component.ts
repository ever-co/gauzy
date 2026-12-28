import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { caseList } from '../../common/case-list';
import { IOrderClaim, RESOLUTION_STATUSES } from '../../models/returns.model';
import { CLAIMS_LINK } from '../../returns-ui.constants';
import { ReturnsApiService } from '../../services/returns-api.service';
import { ReturnsFormatService } from '../../services/returns-format.service';
import { ReturnsFilterComponent } from '../shared/returns-filter.component';
import { ReturnsNoticeComponent } from '../shared/returns-notice.component';
import { ReturnsPagerComponent } from '../shared/returns-pager.component';
import { ReturnsStatusComponent } from '../shared/returns-status.component';

/** Sales → Returns → Claims: what customers say went wrong with an order, and what they ask for. */
@Component({
	selector: 'ngx-claims',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		ReturnsFilterComponent,
		ReturnsNoticeComponent,
		ReturnsPagerComponent,
		ReturnsStatusComponent,
		RouterLink,
		TranslatePipe
	],
	templateUrl: './claims.component.html',
	styleUrl: '../../styles/returns.scss'
})
export class ClaimsComponent {
	private readonly api = inject(ReturnsApiService);
	protected readonly format = inject(ReturnsFormatService);

	protected readonly home = CLAIMS_LINK;
	protected readonly statuses = RESOLUTION_STATUSES;
	protected readonly list = caseList<IOrderClaim>((query) => this.api.claims(query));

	/** What is wrong with the goods, each kind once; the goods sent out in their place are not a problem. */
	protected problemKeys(claim: IOrderClaim): string[] {
		const reasons = (claim.lines ?? []).filter((line) => !line.isAdditionalItem).map((line) => line.reason);
		return [...new Set(reasons)].map((reason) => `RETURNS.CLAIMS.PROBLEM.${reason}`);
	}
}
