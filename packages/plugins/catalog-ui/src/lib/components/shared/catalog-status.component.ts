import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { PublicationStatus } from '../../models/catalog.model';

const STATUS_KEYS: Readonly<Record<PublicationStatus, string>> = {
	[PublicationStatus.DRAFT]: 'CATALOG.STATUS.DRAFT',
	[PublicationStatus.ACTIVE]: 'CATALOG.STATUS.ACTIVE',
	[PublicationStatus.ARCHIVED]: 'CATALOG.STATUS.ARCHIVED'
};

/** A state in words with a colored dot before it; the word alone says everything the color does. */
@Component({
	selector: 'ngx-catalog-status',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [TranslatePipe],
	template: `<span class="dot" [class.on]="on()" aria-hidden="true"></span><span>{{ key() | translate }}</span>`,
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
				box-shadow: inset 0 0 0 1px var(--text-hint-color);
			}
			.dot.on {
				box-shadow: none;
				background: var(--color-success-default);
			}
		`
	]
})
export class CatalogStatusComponent {
	readonly status = input.required<PublicationStatus>();
	/** The words of a place where the state means something narrower, for example "Published" on a channel. */
	readonly labelKey = input<string | null>(null);

	protected readonly on = computed(() => this.status() === PublicationStatus.ACTIVE);
	protected readonly key = computed(() => this.labelKey() ?? STATUS_KEYS[this.status()]);
}
