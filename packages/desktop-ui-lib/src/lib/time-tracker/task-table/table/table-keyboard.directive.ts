import { AfterViewChecked, Directive, ElementRef, inject, Input } from '@angular/core';
import { Angular2SmartTableComponent } from 'angular2-smart-table';

/** Marks a control inside a row, reached from the row with the arrow keys: `<div role="button" data-row-control>`. */
const ROW_CONTROL = '[data-row-control]';

/**
 * Makes the rows of a smart table work with the keyboard, and read out by a screen reader, as a grid does.
 *
 * One row is in the tab order: the last one visited, else the one selected, else the first. The up and down arrows, Home
 * and End move between the rows, and Enter does what a click on the row does. The right arrow goes on to the controls
 * inside the row and the left one back (the other way round in right-to-left languages), Enter and the space bar use a
 * control, and Escape returns to its row.
 *
 * The smart table draws its rows itself, so their attributes are set on the elements once they are drawn.
 */
@Directive({
	selector: 'angular2-smart-table[gauzyTableKeyboard]',
	host: {
		'(focusin)': 'onFocus($event)',
		'(keydown)': 'onKeydown($event)'
	}
})
export class TableKeyboardDirective implements AfterViewChecked {
	/** What the table lists, for screen readers. */
	@Input('gauzyTableKeyboard') public label: string;

	/** What a row is, for screen readers. */
	@Input() public rowLabel: (data: any) => string;

	private readonly host: HTMLElement = inject(ElementRef).nativeElement;
	private readonly table = inject(Angular2SmartTableComponent);

	/** The entry of the row visited last. */
	private visitedId: string;

	/** What to focus once the rows are drawn anew: the place of a row, and of the stop in it. */
	private focusAt: { row: number; stop: number } | null = null;

	/** The rows are about to be drawn anew, with the same entries: the focus stays on the row, or the control, it is on. */
	public keepFocus(): void {
		const { rows } = this;
		const focused = document.activeElement as HTMLElement;
		const row = rows.indexOf(focused?.closest('tr'));
		this.focusAt = row < 0 ? null : { row, stop: this.stopsOf(rows[row]).indexOf(focused) };
	}

	public ngAfterViewChecked(): void {
		const { rows } = this;
		const grid = this.host.querySelector('table');
		if (!grid) {
			return;
		}
		setAttribute(grid, 'role', 'grid');
		setAttribute(grid, 'aria-label', this.label);

		const entries = this.table.grid.getRows();
		const visited = entries.findIndex((entry) => entry.getData().id === this.visitedId);
		const inTabOrder =
			visited < 0
				? Math.max(
						entries.findIndex(({ isSelected }) => isSelected),
						0
					)
				: visited;
		rows.forEach((row, index) => {
			const entry = entries[index];
			setAttribute(row, 'tabindex', index === inTabOrder ? '0' : '-1');
			setAttribute(row, 'aria-selected', String(!!entry?.isSelected));
			setAttribute(row, 'aria-label', entry && this.rowLabel?.(entry.getData()));
		});

		if (this.focusAt !== null) {
			const { row: place, stop } = this.focusAt;
			const row = rows[visited < 0 ? Math.min(place, rows.length - 1) : visited];
			this.focusAt = null;
			(row && (this.stopsOf(row)[stop] ?? row))?.focus({ preventScroll: true });
		}
	}

	protected onFocus({ target }: FocusEvent): void {
		const index = this.rows.indexOf((target as HTMLElement).closest('tr'));
		if (index >= 0) {
			this.visitedId = this.table.grid.getRows()[index]?.getData().id;
		}
	}

	protected onKeydown(event: KeyboardEvent): void {
		const target = event.target as HTMLElement;
		const { rows } = this;
		const row = target.closest('tr');
		const index = rows.indexOf(row);
		// Keys typed in an input of a row are the input's own
		const isControl = target.matches(ROW_CONTROL);
		if (index < 0 || !(target === row || isControl) || event.ctrlKey || event.altKey || event.metaKey) {
			return;
		}

		const stops = this.stopsOf(row);
		const isRightToLeft = getComputedStyle(this.host).direction === 'rtl';
		const next = stops[stops.indexOf(target) + 1];
		const previous = stops[stops.indexOf(target) - 1];
		switch (event.key) {
			case 'ArrowDown':
				rows[index + 1]?.focus();
				break;
			case 'ArrowUp':
				rows[index - 1]?.focus();
				break;
			case 'Home':
				rows[0].focus();
				break;
			case 'End':
				rows[rows.length - 1].focus();
				break;
			case 'ArrowRight':
				(isRightToLeft ? previous : next)?.focus();
				break;
			case 'ArrowLeft':
				(isRightToLeft ? next : previous)?.focus();
				break;
			case 'Enter':
				this.use(target, isControl, event.repeat);
				break;
			case ' ':
				if (!isControl) {
					return;
				}
				this.use(target, isControl, event.repeat);
				break;
			case 'Escape':
				if (!isControl) {
					return;
				}
				row.focus();
				break;
			default:
				return;
		}
		event.preventDefault();
	}

	/** Clicks the row, or the control alone: its row is not clicked with it. */
	private use(target: HTMLElement, isControl: boolean, isRepeat: boolean): void {
		if (!isRepeat) {
			target.dispatchEvent(new MouseEvent('click', { bubbles: !isControl, cancelable: true }));
		}
	}

	/** Where the keyboard stops in a row: the row itself, then its controls. */
	private stopsOf(row: HTMLElement): HTMLElement[] {
		return [row, ...Array.from(row.querySelectorAll<HTMLElement>(ROW_CONTROL))];
	}

	private get rows(): HTMLElement[] {
		return Array.from(this.host.querySelectorAll<HTMLElement>('tr.angular2-smart-row'));
	}
}

/** Sets an attribute that is not set so already: the rows are gone through each time the table is checked. */
function setAttribute(element: HTMLElement, name: string, value: string): void {
	if (!value) {
		element.removeAttribute(name);
	} else if (element.getAttribute(name) !== value) {
		element.setAttribute(name, value);
	}
}
