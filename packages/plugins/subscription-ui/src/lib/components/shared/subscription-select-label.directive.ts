import { AfterViewInit, Directive, ElementRef, inject } from '@angular/core';

let selects = 0;

/**
 * Names the button inside a select after the `aria-label` of the select: the button takes the focus, and by itself it
 * says only what is chosen. The name comes first and the choice after it, both read from the page as they stand.
 */
@Directive({ selector: 'nb-select[ngxSubscriptionSelectLabel]' })
export class SubscriptionSelectLabelDirective implements AfterViewInit {
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

	ngAfterViewInit(): void {
		const button = this.host.querySelector('button');
		if (!button) return;
		this.host.id ||= `subscription-select-${++selects}`;
		button.id ||= `${this.host.id}-button`;
		button.setAttribute('aria-labelledby', `${this.host.id} ${button.id}`);
	}
}
