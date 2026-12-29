import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { CatalogChange } from '../../common/catalog-request';

/** Says beside a control that its change was not saved, with what the API wrote about it. */
@Component({
	selector: 'ngx-catalog-refused',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [TranslatePipe],
	template: `
		<div role="alert">
			@if (change().refused()) {
				<p class="problem" data-test="refused">
					{{ 'CATALOG.NOT_SAVED' | translate }}
					@if (change().detail(); as detail) {
						<span class="detail">{{ detail }}</span>
					}
				</p>
			}
		</div>
	`,
	styles: [
		`
			:host {
				display: block;
				text-align: start;
			}
			.problem {
				margin: 0.5rem 0 0;
				font-size: 0.75rem;
				line-height: 1rem;
				color: var(--text-danger-color);
			}
			.detail {
				display: block;
				color: var(--text-hint-color);
				overflow-wrap: anywhere;
			}
		`
	]
})
export class CatalogRefusedComponent {
	readonly change = input.required<CatalogChange>();
}
