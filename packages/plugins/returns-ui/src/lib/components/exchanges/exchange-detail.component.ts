import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NbButtonModule, NbDialogService } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { PermissionsEnum } from '@gauzy/contracts';
import { exchangeActions, exchangeBlockerKey, ResolutionAction } from '../../common/case-actions';
import { caseDetail } from '../../common/case-detail';
import {
	ChangeName,
	NOTE_OPTIONAL,
	questionWords,
	REASON_OPTIONAL,
	REASON_REQUIRED
} from '../../common/case-questions';
import { IOrderExchange } from '../../models/returns.model';
import { EXCHANGES_LINK, RETURNS_LINK } from '../../returns-ui.constants';
import { ReturnsAccessService } from '../../services/returns-access.service';
import { ReturnsApiService } from '../../services/returns-api.service';
import { ReturnsFormatService } from '../../services/returns-format.service';
import { askReturns } from '../shared/returns-action-dialog.component';
import { ReturnsInactiveDirective } from '../shared/returns-inactive.directive';
import { ReturnsNoticeComponent } from '../shared/returns-notice.component';
import { ReturnsStatusComponent } from '../shared/returns-status.component';
import { ExchangeDifferenceComponent } from './exchange-difference.component';

/** One exchange: the return that brings the goods back, the goods that go out, and who pays the difference. */
@Component({
	selector: 'ngx-exchange-detail',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		ExchangeDifferenceComponent,
		NbButtonModule,
		ReturnsInactiveDirective,
		ReturnsNoticeComponent,
		ReturnsStatusComponent,
		RouterLink,
		TranslatePipe
	],
	templateUrl: './exchange-detail.component.html',
	styleUrl: '../return-detail/return-detail.component.scss'
})
export class ExchangeDetailComponent {
	private readonly access = inject(ReturnsAccessService);
	private readonly api = inject(ReturnsApiService);
	private readonly dialogs = inject(NbDialogService);
	protected readonly format = inject(ReturnsFormatService);

	protected readonly home = EXCHANGES_LINK;
	protected readonly returns = RETURNS_LINK;
	protected readonly page = caseDetail<IOrderExchange>((id) => this.api.exchange(id));

	protected readonly actions = computed<ResolutionAction[]>(() => {
		const exchange = this.page.read.answer();
		return exchange ? exchangeActions(exchange, this.access.holds) : [];
	});
	/** Why the exchange cannot be approved yet, said to the people who may approve it. */
	protected readonly blockerKey = computed(() => {
		const exchange = this.page.read.answer();
		return exchange && this.actions().includes('approve') ? exchangeBlockerKey(exchange) : null;
	});
	protected readonly canOpenReturns = computed(() => this.access.holds(PermissionsEnum.RETURNS_VIEW));

	protected start(action: ResolutionAction): void {
		const { id } = this.page.seen();
		if (action === 'approve') {
			if (this.blockerKey()) return;
			askReturns(this.dialogs, {
				...this.question('APPROVE'),
				text: NOTE_OPTIONAL,
				submit: ({ text }) => this.api.approveExchange(id, text)
			});
		} else if (action === 'reject') {
			askReturns(this.dialogs, {
				...this.question('REJECT'),
				text: REASON_REQUIRED,
				submit: ({ text }) => this.api.rejectExchange(id, text)
			});
		} else if (action === 'cancel') {
			askReturns(this.dialogs, {
				...this.question('CANCEL'),
				text: REASON_OPTIONAL,
				submit: ({ text }) => this.api.cancelExchange(id, text)
			});
		} else {
			askReturns(this.dialogs, {
				...this.question('CLOSE'),
				text: NOTE_OPTIONAL,
				submit: ({ text }) => this.api.closeExchange(id, text)
			});
		}
	}

	private question(change: ChangeName) {
		const messages = `RETURNS.EXCHANGES.${change}`;
		return {
			...questionWords(change, messages, { number: this.page.seen().number }),
			// An exchange has no reason of its own: the API keeps one as its note.
			current: () => ({ replaces: this.page.seen().note }),
			done: () => this.page.finish(`${messages}.DONE`),
			refused: () => this.page.load()
		};
	}
}
