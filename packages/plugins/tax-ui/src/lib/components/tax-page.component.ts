import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { NbAlertModule, NbButtonModule, NbCardModule, NbSpinnerModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { TaxPageView } from '../tax-errors';

/**
 * The frame of a tax settings page: its title, its one action, and either the page's content or the reason it cannot
 * be shown (still loading, tax switched off, no permission, no answer).
 */
@Component({
	selector: 'ngx-tax-page',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbAlertModule, NbButtonModule, NbCardModule, NbSpinnerModule, TranslatePipe],
	template: `
		<nb-card class="card-scroll">
			<nb-card-header class="header">
				<div class="header-copy">
					<h4>{{ heading() | translate }}</h4>
					<p class="subtitle">{{ subtitle() | translate }}</p>
				</div>
				<ng-content select="[taxPageAction]"></ng-content>
			</nb-card-header>
			<nb-card-body>
				@switch (view()) {
					@case ('loading') {
						<div class="loading" data-test="loading" role="status">
							<nb-spinner
								size="medium"
								status="primary"
								[message]="'TAX_ENGINE.COMMON.LOADING' | translate"
							></nb-spinner>
						</div>
					}
					@case ('unavailable') {
						<p class="notice" data-test="unavailable">{{ 'TAX_ENGINE.COMMON.UNAVAILABLE' | translate }}</p>
					}
					@case ('forbidden') {
						<p class="notice" data-test="forbidden">{{ 'TAX_ENGINE.COMMON.FORBIDDEN' | translate }}</p>
					}
					@case ('error') {
						<nb-alert status="danger" role="alert" data-test="load-error">
							{{ 'TAX_ENGINE.COMMON.LOAD_FAILED' | translate }}
						</nb-alert>
						<button
							nbButton
							outline
							size="small"
							status="basic"
							type="button"
							data-test="retry"
							(click)="retry.emit()"
						>
							{{ 'TAX_ENGINE.COMMON.RETRY' | translate }}
						</button>
					}
					@default {
						<ng-content></ng-content>
					}
				}
			</nb-card-body>
		</nb-card>
	`,
	styles: `
		/* The card is pinned to the page frame by .card-scroll, whose global rule stops the body from scrolling. */
		:host nb-card.card-scroll > nb-card-body {
			flex: 1 1 auto;
			min-height: 0;
			height: auto;
			overflow: auto;
		}

		.header {
			display: flex;
			justify-content: space-between;
			align-items: flex-start;
			gap: 1rem;
		}

		.header-copy {
			min-width: 0;
		}

		h4 {
			margin: 0;
		}

		.subtitle {
			margin: 0.25rem 0 0;
			font-size: 0.75rem;
			font-weight: 400;
			line-height: 1.125rem;
			color: var(--text-hint-color);
		}

		.loading {
			position: relative;
			min-height: 8rem;
		}

		.notice {
			margin: 0;
			font-size: 0.875rem;
			color: var(--text-hint-color);
		}
	`
})
export class TaxPageComponent {
	/** Translation keys. */
	readonly heading = input.required<string>();
	readonly subtitle = input.required<string>();
	readonly view = input.required<TaxPageView>();
	readonly retry = output<void>();
}
