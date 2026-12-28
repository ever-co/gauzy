import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';

/**
 * The small picture of an item beside its name, or the first letter of the name where there is none. It says nothing
 * the name does not, so a screen reader passes over it.
 */
@Component({
	selector: 'ngx-catalog-thumb',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { 'aria-hidden': 'true' },
	template: `
		@if (shown(); as url) {
			<img [src]="url" alt="" loading="lazy" (error)="shown.set(null)" />
		} @else {
			<span>{{ letter() }}</span>
		}
	`,
	styles: [
		`
			:host {
				display: inline-flex;
				flex: none;
				align-items: center;
				justify-content: center;
				width: 2rem;
				height: 2rem;
				overflow: hidden;
				border-radius: 0.25rem;
				box-shadow: inset 0 0 0 1px var(--gauzy-border-default-color, var(--border-basic-color-3));
				font-size: 0.75rem;
				font-weight: 600;
				line-height: 1;
				color: var(--text-hint-color);
			}
			img {
				width: 100%;
				height: 100%;
				object-fit: cover;
			}
		`
	]
})
export class CatalogThumbComponent {
	readonly url = input<string | null>(null);
	readonly name = input.required<string>();

	/** Falls back to the letter when the picture cannot be loaded. */
	protected readonly shown = linkedSignal(() => this.url());
	protected readonly letter = computed(() => [...this.name().trim()][0]?.toLocaleUpperCase() ?? '');
}
