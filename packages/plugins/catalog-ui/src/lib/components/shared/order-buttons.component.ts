import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { NbButtonModule, NbIconModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { CatalogInactiveDirective } from './catalog-inactive.directive';

/**
 * Moves one entry of an ordered list a place up or down, and takes it out of the list. The first entry cannot go up
 * and the last cannot go down; those buttons stay in place and focusable, so the ones beside them do not shift.
 */
@Component({
	selector: 'ngx-order-buttons',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [CatalogInactiveDirective, NbButtonModule, NbIconModule, TranslatePipe],
	template: `
		<button
			nbButton
			ghost
			size="small"
			type="button"
			data-test="up"
			[ngxCatalogInactive]="busy() || index() === 0"
			[attr.aria-label]="'CATALOG.ORDER.UP' | translate: { name: name() }"
			(click)="move(-1)"
		>
			<nb-icon icon="arrow-upward-outline"></nb-icon>
		</button>
		<button
			nbButton
			ghost
			size="small"
			type="button"
			data-test="down"
			[ngxCatalogInactive]="busy() || index() === count() - 1"
			[attr.aria-label]="'CATALOG.ORDER.DOWN' | translate: { name: name() }"
			(click)="move(1)"
		>
			<nb-icon icon="arrow-downward-outline"></nb-icon>
		</button>
		<button
			nbButton
			ghost
			size="small"
			type="button"
			data-test="remove"
			[ngxCatalogInactive]="busy()"
			[attr.aria-label]="'CATALOG.ORDER.REMOVE' | translate: { name: name() }"
			(click)="take()"
		>
			<nb-icon icon="close-outline"></nb-icon>
		</button>
	`,
	styles: [
		`
			:host {
				display: inline-flex;
			}
			button[aria-disabled='true'] {
				opacity: 0.4;
				cursor: default;
			}
		`
	]
})
export class OrderButtonsComponent {
	/** What the entry is called, for a screen reader. */
	readonly name = input.required<string>();
	readonly index = input.required<number>();
	readonly count = input.required<number>();
	readonly busy = input(false);

	readonly moveBy = output<-1 | 1>();
	readonly remove = output<void>();

	protected move(step: -1 | 1): void {
		const to = this.index() + step;
		if (!this.busy() && to >= 0 && to < this.count()) this.moveBy.emit(step);
	}

	protected take(): void {
		if (!this.busy()) this.remove.emit();
	}
}
