import {
	ChangeDetectionStrategy,
	Component,
	computed,
	ElementRef,
	inject,
	input,
	output,
	signal,
	viewChildren
} from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { billingYears, IBillingMonth } from '../../common/billing-months';
import { STATUS_KEYS } from '../../common/subscription-status';
import { CYCLE_STATUSES, ISubscriptionCycle } from '../../models/subscription.model';
import { SubscriptionFormatService } from '../../services/subscription-format.service';

/** How far each key moves the focus: along a year, and between the years, which are drawn the newest first. */
const STEPS: Readonly<Record<string, { months?: number; years?: number }>> = {
	ArrowLeft: { months: -1 },
	ArrowRight: { months: 1 },
	ArrowUp: { years: -1 },
	ArrowDown: { years: 1 }
};

/**
 * What became of the bills of the last 36 months, a row a year and a square a month. Each outcome has a shape of its
 * own beside its color. The map is one stop of the tab key; the arrows, Home and End move inside it, and Enter picks a
 * month, for which the billing history below is the same in words.
 */
@Component({
	selector: 'ngx-billing-heat-map',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [TranslatePipe],
	templateUrl: './billing-heat-map.component.html',
	styleUrl: './billing-heat-map.component.scss'
})
export class BillingHeatMapComponent {
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
	private readonly translate = inject(TranslateService);
	protected readonly format = inject(SubscriptionFormatService);
	private readonly squares = viewChildren<ElementRef<HTMLButtonElement>>('square');

	readonly cycles = input.required<readonly ISubscriptionCycle[]>();
	/** The month picked, as `2026-03`. */
	readonly picked = input<string | null>(null);
	/** A month with bills was picked, or the one that was is let go. */
	readonly pick = output<string | null>();

	protected readonly keys = STATUS_KEYS;
	protected readonly months = Array.from({ length: 12 }, (_, month) => month);
	protected readonly years = computed(() => billingYears(this.cycles(), new Date()));

	/** The outcomes that are drawn, for the legend. */
	protected readonly outcomes = computed(() => {
		const drawn = new Set(this.inMap().map((month) => month.outcome));
		return CYCLE_STATUSES.filter((status) => drawn.has(status));
	});

	private readonly inMap = computed(() =>
		this.years().flatMap((year) => year.months.filter((month): month is IBillingMonth => !!month))
	);
	private readonly visited = signal<string | null>(null);

	/** The one square the tab key stops at: the last one visited, the month picked, or the latest one with a bill. */
	protected readonly stop = computed(() => {
		const months = this.inMap();
		const known = [this.visited(), this.picked()].find((key) => months.some((month) => month.key === key));
		return known ?? (this.latestOf(months.filter((month) => month.outcome)) ?? this.latestOf(months))?.key;
	});

	/** `March 2026: Paid, $20.00`, for the tooltip and for whoever does not see the square. */
	protected nameOf(month: IBillingMonth): string {
		const name = this.format.month(month.year, month.month);
		const bills = month.cycles.map(
			(cycle) =>
				`${this.translate.instant(STATUS_KEYS.cycle + cycle.status)}, ${this.format.money(cycle.amount, cycle.currency)}`
		);
		return `${name}: ${bills.length ? bills.join('; ') : this.translate.instant('SUBSCRIPTIONS.HEAT_MAP.NOTHING')}`;
	}

	protected choose(month: IBillingMonth): void {
		this.visited.set(month.key);
		if (month.cycles.length) this.pick.emit(month.key === this.picked() ? null : month.key);
	}

	protected move(event: KeyboardEvent, from: IBillingMonth): void {
		const to = this.targetOf(event.key, from);
		if (!to) return;
		event.preventDefault();
		this.visited.set(to.key);
		this.squares()
			.find((square) => square.nativeElement.dataset['month'] === to.key)
			?.nativeElement.focus();
	}

	private targetOf(key: string, from: IBillingMonth): IBillingMonth | undefined {
		const inYear = this.inMap().filter((month) => month.year === from.year);
		if (key === 'Home') return inYear[0];
		if (key === 'End') return inYear.at(-1);
		const step = STEPS[key];
		if (!step) return undefined;
		// The row runs the other way in a language that is written from right to left.
		const isMirrored = getComputedStyle(this.host.nativeElement).direction === 'rtl';
		const months = (step.months ?? 0) * (isMirrored ? -1 : 1);
		// The years are drawn downward from the newest, so a row down is a year back.
		const date = new Date(from.year - (step.years ?? 0), from.month + months, 1);
		return this.inMap().find((month) => month.year === date.getFullYear() && month.month === date.getMonth());
	}

	private latestOf(months: IBillingMonth[]): IBillingMonth | undefined {
		return months.reduce<IBillingMonth | undefined>(
			(latest, month) => (!latest || month.key > latest.key ? month : latest),
			undefined
		);
	}
}
