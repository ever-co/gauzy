import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { AdminFormatService } from '../../services/admin-format.service';

/**
 * Previous and next of a list the API answers a page at a time, with the rows shown and how many there are.
 *
 * At either end the button stays focusable and says it is disabled (`aria-disabled`) instead of being disabled: a
 * button that disables itself under the keyboard drops the focus to the top of the page.
 */
@Component({
	selector: 'ngx-admin-pager',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbButtonModule, TranslatePipe],
	template: `
		@if (total() > 0) {
			<nav class="pager" [attr.aria-label]="'ADMIN_CONSOLE.PAGER.LABEL' | translate">
				<span aria-live="polite" data-test="range">
					{{ 'ADMIN_CONSOLE.PAGER.RANGE' | translate: range() }}
				</span>
				@if (total() > limit()) {
					<button
						nbButton
						size="tiny"
						status="basic"
						type="button"
						data-test="previous"
						[attr.aria-disabled]="!hasPrevious()"
						(click)="go(-1)"
					>
						{{ 'ADMIN_CONSOLE.PAGER.PREVIOUS' | translate }}
					</button>
					<button
						nbButton
						size="tiny"
						status="basic"
						type="button"
						data-test="next"
						[attr.aria-disabled]="!hasNext()"
						(click)="go(1)"
					>
						{{ 'ADMIN_CONSOLE.PAGER.NEXT' | translate }}
					</button>
				}
			</nav>
		}
	`,
	styles: [
		`
			.pager {
				display: flex;
				align-items: center;
				justify-content: flex-end;
				gap: 0.5rem;
				margin-top: 0.75rem;
				font-size: 0.75rem;
				line-height: 1rem;
				font-variant-numeric: tabular-nums;
				color: var(--text-hint-color);
			}
			[aria-disabled='true'] {
				opacity: 0.5;
				cursor: default;
			}
		`
	]
})
export class AdminPagerComponent {
	private readonly format = inject(AdminFormatService);

	readonly total = input.required<number>();
	readonly offset = input.required<number>();
	readonly limit = input.required<number>();
	/** The offset of the page asked for. */
	readonly move = output<number>();

	protected readonly hasPrevious = computed(() => this.offset() > 0);
	protected readonly hasNext = computed(() => this.offset() + this.limit() < this.total());

	protected range(): { from: string; to: string; total: string } {
		return {
			from: this.format.number(Math.min(this.offset() + 1, this.total())),
			to: this.format.number(Math.min(this.offset() + this.limit(), this.total())),
			total: this.format.number(this.total())
		};
	}

	protected go(direction: 1 | -1): void {
		if (direction === 1 ? !this.hasNext() : !this.hasPrevious()) return;
		this.move.emit(Math.max(0, this.offset() + direction * this.limit()));
	}
}
