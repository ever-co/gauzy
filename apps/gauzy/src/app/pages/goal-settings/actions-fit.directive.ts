import { AfterViewInit, Directive, ElementRef, inject, OnDestroy } from '@angular/core';

/** Set on the parent of the action row while the row does not fit beside the tabs. */
const BELOW_CLASS = 'actions-below';

/** The row's edge offset, the gaps inside it, and the room kept between the tabs and it. */
const GUTTERS = 56;

/**
 * Tells whether an action row fits on the line of the tabs it shares.
 *
 * How wide the two are depends on the language and on the tab, so it is measured. The whole set of actions counts,
 * shown or not: selecting a record does not move the row.
 */
@Directive({
	selector: '[gaActionsFit]',
	standalone: false
})
export class ActionsFitDirective implements AfterViewInit, OnDestroy {
	private readonly row: HTMLElement = inject(ElementRef).nativeElement;
	private readonly observer = new ResizeObserver(() => this.measure());

	ngAfterViewInit(): void {
		[this.parent, ...this.tabs, ...this.actions].forEach((element) => this.observer.observe(element));
		this.measure();
	}

	ngOnDestroy(): void {
		this.observer.disconnect();
		this.parent?.classList.remove(BELOW_CLASS);
	}

	private get parent(): HTMLElement {
		return this.row.parentElement;
	}

	private get tabs(): HTMLElement[] {
		return Array.from(this.parent.querySelectorAll<HTMLElement>('nb-tabset > ul > li'));
	}

	private get actions(): HTMLElement[] {
		return Array.from(
			this.row.querySelectorAll<HTMLElement>('.visible-slot, .actions-slide-inner, ga-layout-selector')
		);
	}

	private measure(): void {
		const needed = [...this.tabs, ...this.actions].reduce((width, { offsetWidth }) => width + offsetWidth, GUTTERS);
		this.parent.classList.toggle(BELOW_CLASS, needed > this.parent.clientWidth);
	}
}
