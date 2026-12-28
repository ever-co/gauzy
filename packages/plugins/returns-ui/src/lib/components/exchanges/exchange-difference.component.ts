import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { IOrderExchange } from '../../models/returns.model';
import { ReturnsFormatService } from '../../services/returns-format.service';

/** Who pays whom at the end of an exchange. It is worked out when the exchange is approved. */
@Component({
	selector: 'ngx-exchange-difference',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [TranslatePipe],
	template: `{{ key() | translate: { amount: amount() } }}`
})
export class ExchangeDifferenceComponent {
	private readonly format = inject(ReturnsFormatService);

	readonly exchange = input.required<Pick<IOrderExchange, 'differenceDue' | 'currency'>>();

	private readonly due = computed(() => {
		const { differenceDue } = this.exchange();
		return differenceDue === null || differenceDue === undefined ? null : Number(differenceDue);
	});
	protected readonly key = computed(() => {
		const due = this.due();
		if (due === null) return 'RETURNS.EXCHANGES.DIFFERENCE.UNKNOWN';
		if (due === 0) return 'RETURNS.EXCHANGES.DIFFERENCE.NONE';
		return due > 0 ? 'RETURNS.EXCHANGES.DIFFERENCE.PAYS' : 'RETURNS.EXCHANGES.DIFFERENCE.GETS_BACK';
	});
	protected readonly amount = computed(() => this.format.money(Math.abs(this.due() ?? 0), this.exchange().currency));
}
