import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NbButtonModule, NbDialogService } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { PermissionsEnum } from '@gauzy/contracts';
import { ReturnAction, returnActions } from '../../common/case-actions';
import { caseDetail } from '../../common/case-detail';
import {
	ChangeName,
	NOTE_OPTIONAL,
	questionWords,
	REASON_OPTIONAL,
	REASON_REQUIRED
} from '../../common/case-questions';
import { quantityUnits, sumQuantities } from '../../common/decimal';
import { reasonLabels, reasonsOf } from '../../common/reason-labels';
import { outstandingOf } from '../../common/receipt';
import { RetryKey } from '../../common/retry-key';
import { isUncertain } from '../../common/returns-refusal';
import { IOrderReturn, IOrderReturnLine, IReturnShipment } from '../../models/returns.model';
import { CLAIMS_LINK, EXCHANGES_LINK, RETURNS_LINK } from '../../returns-ui.constants';
import { ReturnsAccessService } from '../../services/returns-access.service';
import { ReturnsApiService } from '../../services/returns-api.service';
import { ReturnsFormatService } from '../../services/returns-format.service';
import { ReceiveDialogComponent } from '../receive-dialog/receive-dialog.component';
import { askReturns } from '../shared/returns-action-dialog.component';
import { ReturnsNoticeComponent } from '../shared/returns-notice.component';
import { ReturnsStatusComponent } from '../shared/returns-status.component';
import { ShippingDialogComponent } from '../shipping-dialog/shipping-dialog.component';

/** The label of a carrier opens from an address of the web only; anything else is not offered as a link. */
function webAddress(url: string | null | undefined): string | null {
	return url && /^https?:\/\//i.test(url) ? url : null;
}

/**
 * One return: its order, its lines with how much of each came back, and what may be done with it next. Every change is
 * made from a dialog, on the version of the return shown here.
 */
@Component({
	selector: 'ngx-return-detail',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbButtonModule, ReturnsNoticeComponent, ReturnsStatusComponent, RouterLink, TranslatePipe],
	templateUrl: './return-detail.component.html',
	styleUrl: './return-detail.component.scss'
})
export class ReturnDetailComponent {
	private readonly access = inject(ReturnsAccessService);
	private readonly api = inject(ReturnsApiService);
	private readonly dialogs = inject(NbDialogService);
	protected readonly format = inject(ReturnsFormatService);

	protected readonly home = RETURNS_LINK;
	protected readonly claims = CLAIMS_LINK;
	protected readonly exchanges = EXCHANGES_LINK;

	/** The shipment made from this page, with the label the carrier answered. */
	protected readonly shipment = signal<IReturnShipment | null>(null);
	protected readonly labelUrl = computed(() => webAddress(this.shipment()?.labelUrl));

	protected readonly page = caseDetail<IOrderReturn>(
		(id) => this.api.return(id),
		() => this.shipment.set(null)
	);
	private readonly labels = reasonLabels();

	protected readonly actions = computed<ReturnAction[]>(() => {
		const record = this.page.read.answer();
		return record ? returnActions(record, this.access.holds) : [];
	});
	protected readonly canOpenClaims = computed(() => this.access.holds(PermissionsEnum.CLAIMS_VIEW));
	protected readonly canOpenExchanges = computed(() => this.access.holds(PermissionsEnum.EXCHANGES_VIEW));

	protected outstanding(line: IOrderReturnLine): string {
		return this.format.quantity(outstandingOf(line));
	}

	/** How wide a part of the bar of a line is: what came back sound, or what came back damaged. */
	protected share(quantity: string, line: IOrderReturnLine): string {
		const total = quantityUnits(line.quantity);
		return `${total > 0 ? Math.min(100, (quantityUnits(quantity) / total) * 100) : 0}%`;
	}

	protected lineReason(line: IOrderReturnLine): string {
		return (line.reasonId && this.labels().get(line.reasonId)) || '–';
	}

	/** The reasons by name; what was written on the return has a place of its own on the page. */
	protected reasons(record: IOrderReturn): string {
		return reasonsOf({ ...record, reason: null }, this.labels());
	}

	protected start(action: ReturnAction): void {
		const changes: Record<ReturnAction, () => void> = {
			approve: () => this.approve(),
			receive: () => this.receive(),
			refund: () => this.refund(),
			shipping: () => this.ship(),
			close: () => this.close(),
			reject: () => this.reject(),
			cancel: () => this.cancel()
		};
		changes[action]();
	}

	private approve(): void {
		askReturns(this.dialogs, {
			...this.question('APPROVE'),
			text: NOTE_OPTIONAL,
			current: () => ({ replaces: this.page.seen().note }),
			submit: ({ text }) => this.api.approveReturn(this.page.seen(), text)
		});
	}

	private reject(): void {
		askReturns(this.dialogs, {
			...this.question('REJECT'),
			text: REASON_REQUIRED,
			current: () => ({ replaces: this.page.seen().reason }),
			submit: ({ text }) => this.api.rejectReturn(this.page.seen(), text)
		});
	}

	private cancel(): void {
		askReturns(this.dialogs, {
			...this.question('CANCEL'),
			text: REASON_OPTIONAL,
			current: () => ({ replaces: this.page.seen().reason }),
			submit: ({ text }) => this.api.cancelReturn(this.page.seen(), text)
		});
	}

	/** Closing a return that is not complete says what is given up on. */
	private close(): void {
		askReturns(this.dialogs, {
			...this.question('CLOSE'),
			current: () => {
				const missing = sumQuantities((this.page.seen().lines ?? []).map(outstandingOf));
				return missing > 0
					? {
							messageKey: 'RETURNS.DETAIL.CLOSE.MESSAGE_SHORT',
							params: { missing: this.format.quantity(missing) }
						}
					: {};
			},
			submit: () => this.api.closeReturn(this.page.seen())
		});
	}

	private refund(): void {
		const { currency } = this.page.seen();
		const key = new RetryKey();
		askReturns(this.dialogs, {
			...this.question('REFUND'),
			current: () => ({
				params: { recorded: this.format.money(this.page.seen().refundAmount ?? 0, currency) }
			}),
			amount: { labelKey: 'RETURNS.DIALOG.AMOUNT', currency },
			text: NOTE_OPTIONAL,
			submit: ({ amount, text }) => {
				const body = { amount, ...(text ? { note: text } : {}) };
				return this.api.refundReturn(this.page.seen(), body, key.for(body));
			},
			refused: (error) => {
				key.failed(error);
				this.page.load();
			}
		});
	}

	private receive(): void {
		const key = new RetryKey();
		this.dialogs.open(ReceiveDialogComponent, {
			context: {
				record: computed(() => this.page.seen()),
				item: this.page.item,
				submit: (body) => this.api.receiveReturn(this.page.seen(), body, key.for(body)),
				done: () => this.page.finish('RETURNS.DETAIL.RECEIVE.DONE'),
				refused: (error) => {
					key.failed(error);
					this.page.load();
				}
			},
			closeOnBackdropClick: false
		});
	}

	/**
	 * The route takes no `Idempotency-Key`. Where nobody knows if the shipment was made, the next attempt names the
	 * version of the last one. The API refuses it before anything is made, once the first one changed the return.
	 */
	private ship(): void {
		let sent = this.page.seen();
		let isUnknown = false;
		this.dialogs.open(ShippingDialogComponent, {
			context: {
				record: this.page.seen(),
				submit: (body) => {
					if (!isUnknown) sent = this.page.seen();
					return this.api.shipReturn(sent, body);
				},
				done: (shipment) => {
					this.shipment.set(shipment);
					this.page.finish('RETURNS.DETAIL.SHIPPING.DONE');
				},
				refused: (error) => {
					isUnknown = isUncertain(error);
					this.page.load();
				}
			},
			closeOnBackdropClick: false
		});
	}

	/** The words of a change, and what the page does once it is made or refused. */
	private question(change: ChangeName) {
		const messages = `RETURNS.DETAIL.${change}`;
		return {
			...questionWords(change, messages, { number: this.page.seen().number }),
			done: () => this.page.finish(`${messages}.DONE`),
			refused: () => this.page.load()
		};
	}
}
