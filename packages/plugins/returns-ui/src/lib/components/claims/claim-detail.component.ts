import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NbButtonModule, NbDialogService } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { PermissionsEnum } from '@gauzy/contracts';
import { claimActions, hasUnfinishedRefund, ResolutionAction } from '../../common/case-actions';
import { caseDetail } from '../../common/case-detail';
import {
	ChangeName,
	NOTE_OPTIONAL,
	questionWords,
	REASON_OPTIONAL,
	REASON_REQUIRED
} from '../../common/case-questions';
import { IOrderClaim } from '../../models/returns.model';
import { CLAIMS_LINK, RETURNS_LINK } from '../../returns-ui.constants';
import { ReturnsAccessService } from '../../services/returns-access.service';
import { ReturnsApiService } from '../../services/returns-api.service';
import { ReturnsFormatService } from '../../services/returns-format.service';
import { askReturns, ICurrentWords } from '../shared/returns-action-dialog.component';
import { ReturnsNoticeComponent } from '../shared/returns-notice.component';
import { ReturnsStatusComponent } from '../shared/returns-status.component';

/** One claim: what is wrong with which goods, what the customer asks for, and the decision about it. */
@Component({
	selector: 'ngx-claim-detail',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbButtonModule, ReturnsNoticeComponent, ReturnsStatusComponent, RouterLink, TranslatePipe],
	templateUrl: './claim-detail.component.html',
	styleUrl: '../return-detail/return-detail.component.scss'
})
export class ClaimDetailComponent {
	private readonly access = inject(ReturnsAccessService);
	private readonly api = inject(ReturnsApiService);
	private readonly dialogs = inject(NbDialogService);
	protected readonly format = inject(ReturnsFormatService);

	protected readonly home = CLAIMS_LINK;
	protected readonly returns = RETURNS_LINK;
	protected readonly page = caseDetail<IOrderClaim>((id) => this.api.claim(id));

	protected readonly actions = computed<ResolutionAction[]>(() => {
		const claim = this.page.read.answer();
		return claim ? claimActions(claim, this.access.holds) : [];
	});
	protected readonly refundUnfinished = computed(() => {
		const claim = this.page.read.answer();
		return !!claim && hasUnfinishedRefund(claim);
	});
	protected readonly canOpenReturns = computed(() => this.access.holds(PermissionsEnum.RETURNS_VIEW));

	protected start(action: ResolutionAction): void {
		const { id, type, currency, refundAmount } = this.page.seen();
		if (action === 'approve' && type === 'REFUND') {
			askReturns(this.dialogs, {
				...this.question('APPROVE', 'APPROVE_REFUND'),
				amount: { labelKey: 'RETURNS.DIALOG.AMOUNT', currency, value: this.plainAmount(refundAmount) },
				text: NOTE_OPTIONAL,
				current: () => ({ replaces: this.page.seen().note }),
				submit: ({ amount, text }) => this.api.approveClaim(id, { refundAmount: amount, note: text })
			});
		} else if (action === 'approve') {
			askReturns(this.dialogs, {
				...this.question('APPROVE', 'APPROVE_REPLACE'),
				text: NOTE_OPTIONAL,
				current: () => ({ replaces: this.page.seen().note }),
				submit: ({ text }) => this.api.approveClaim(id, { note: text })
			});
		} else if (action === 'reject') {
			askReturns(this.dialogs, {
				...this.question('REJECT'),
				text: REASON_REQUIRED,
				current: () => this.ending(this.page.seen().reason),
				submit: ({ text }) => this.api.rejectClaim(id, text)
			});
		} else if (action === 'cancel') {
			askReturns(this.dialogs, {
				...this.question('CANCEL'),
				text: REASON_OPTIONAL,
				current: () => this.ending(this.page.seen().reason),
				submit: ({ text }) => this.api.cancelClaim(id, text)
			});
		} else {
			askReturns(this.dialogs, {
				...this.question('CLOSE'),
				text: NOTE_OPTIONAL,
				current: () => this.ending(this.page.seen().note),
				submit: ({ text }) => this.api.closeClaim(id, text)
			});
		}
	}

	/** Ends a claim whose refund was never confirmed only with a warning: the money may be with the customer already. */
	private ending(replaces: string | null | undefined): ICurrentWords {
		return { replaces, ...(this.refundUnfinished() ? { messageKey: 'RETURNS.CLAIMS.CHECK_REFUND' } : {}) };
	}

	/** The amount asked for as somebody would type it: without the zeros the API keeps after it. */
	private plainAmount(amount: string | null | undefined): string {
		return amount ? String(Number(amount)) : '';
	}

	private question(change: ChangeName, message: string = change) {
		const messages = `RETURNS.CLAIMS.${message}`;
		return {
			...questionWords(change, messages, { number: this.page.seen().number }),
			done: () => this.page.finish(`${messages}.DONE`),
			refused: () => this.page.load()
		};
	}
}
