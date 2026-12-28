import { afterNextRender, ElementRef, inject } from '@angular/core';

/**
 * Puts the cursor in the first field of a dialog once it is there; called in the dialog's constructor. Nebular moves the
 * focus before the fields inside an `@if` or `@for` are rendered, so it would land on a later one or on a button.
 */
export function focusFirstField(): void {
	const { nativeElement } = inject<ElementRef<HTMLElement>>(ElementRef);
	afterNextRender(() => nativeElement.querySelector<HTMLElement>('input, textarea')?.focus());
}
