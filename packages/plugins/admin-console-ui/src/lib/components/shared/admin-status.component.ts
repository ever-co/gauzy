import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { StatusTone } from '../../common/console-status';

/** A state in words with a colored dot before it; the word alone says everything the color does. */
@Component({
	selector: 'ngx-admin-status',
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `<span class="dot" [attr.data-tone]="tone()" aria-hidden="true"></span
		><span><ng-content></ng-content></span>`,
	styles: [
		`
			:host {
				display: inline-flex;
				align-items: baseline;
				gap: 0.5rem;
			}
			.dot {
				flex: none;
				width: 0.5rem;
				height: 0.5rem;
				border-radius: 50%;
				background: var(--text-disabled-color);
			}
			.dot[data-tone='good'] {
				background: var(--color-success-default);
			}
			.dot[data-tone='warn'] {
				background: var(--color-warning-default);
			}
			.dot[data-tone='bad'] {
				background: var(--color-danger-default);
			}
		`
	]
})
export class AdminStatusComponent {
	readonly tone = input<StatusTone>('quiet');
}
