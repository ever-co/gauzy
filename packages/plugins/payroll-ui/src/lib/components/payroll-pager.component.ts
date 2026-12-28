import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { NbButtonModule, NbIconModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { PAYROLL_PAGE_SIZE } from '../payroll-ui.constants';

/** Which rows of a list are shown, and the way to the page before and the page after. */
@Component({
	selector: 'ngx-payroll-pager',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbButtonModule, NbIconModule, TranslatePipe],
	template: `
		@if (total() > size) {
			<span class="range" data-test="page-range">{{
				'PAYROLL.PAGER.RANGE' | translate: { from: (page() - 1) * size + 1, to: last(), total: total() }
			}}</span>
			<button
				nbButton
				ghost
				size="small"
				type="button"
				data-test="page-previous"
				[attr.aria-label]="'PAYROLL.PAGER.PREVIOUS' | translate"
				[disabled]="page() === 1"
				(click)="go.emit(page() - 1)"
			>
				<nb-icon icon="arrow-ios-back-outline"></nb-icon>
			</button>
			<button
				nbButton
				ghost
				size="small"
				type="button"
				data-test="page-next"
				[attr.aria-label]="'PAYROLL.PAGER.NEXT' | translate"
				[disabled]="last() >= total()"
				(click)="go.emit(page() + 1)"
			>
				<nb-icon icon="arrow-ios-forward-outline"></nb-icon>
			</button>
		}
	`,
	styles: `
		:host {
			display: flex;
			align-items: center;
			justify-content: flex-end;
			gap: 0.25rem;
			margin-top: 0.5rem;
		}
		.range {
			margin-inline-end: 0.5rem;
			color: var(--text-hint-color);
			font-size: 0.875rem;
			font-variant-numeric: tabular-nums;
		}
		:host-context([dir='rtl']) nb-icon {
			transform: scaleX(-1);
		}
	`
})
export class PayrollPagerComponent {
	readonly size = PAYROLL_PAGE_SIZE;
	readonly total = input.required<number>();
	readonly page = input.required<number>();
	readonly go = output<number>();
	readonly last = computed(() => Math.min(this.page() * this.size, this.total()));
}
