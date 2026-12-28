import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { caseList } from '../../common/case-list';
import { sumQuantities } from '../../common/decimal';
import { IOrderExchange, RESOLUTION_STATUSES } from '../../models/returns.model';
import { EXCHANGES_LINK } from '../../returns-ui.constants';
import { ReturnsApiService } from '../../services/returns-api.service';
import { ReturnsFormatService } from '../../services/returns-format.service';
import { ReturnsFilterComponent } from '../shared/returns-filter.component';
import { ReturnsNoticeComponent } from '../shared/returns-notice.component';
import { ReturnsPagerComponent } from '../shared/returns-pager.component';
import { ReturnsStatusComponent } from '../shared/returns-status.component';
import { ExchangeDifferenceComponent } from './exchange-difference.component';

/** Sales → Returns → Exchanges: goods that come back and the goods that go out in their place. */
@Component({
	selector: 'ngx-exchanges',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		ExchangeDifferenceComponent,
		ReturnsFilterComponent,
		ReturnsNoticeComponent,
		ReturnsPagerComponent,
		ReturnsStatusComponent,
		RouterLink,
		TranslatePipe
	],
	templateUrl: './exchanges.component.html',
	styleUrl: '../../styles/returns.scss'
})
export class ExchangesComponent {
	private readonly api = inject(ReturnsApiService);
	protected readonly format = inject(ReturnsFormatService);

	protected readonly home = EXCHANGES_LINK;
	protected readonly statuses = RESOLUTION_STATUSES;
	protected readonly list = caseList<IOrderExchange>((query) => this.api.exchanges(query));

	protected goingOut(exchange: IOrderExchange): string {
		return this.format.quantity(sumQuantities((exchange.lines ?? []).map((line) => line.quantity)));
	}
}
