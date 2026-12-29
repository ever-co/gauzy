import { Directive, input } from '@angular/core';

/**
 * Says that a button does nothing now (`aria-disabled`) and leaves it focusable: a button that is disabled under the
 * keyboard drops the focus to the top of the page. The page ignores the click itself.
 *
 * A host binding and not one in the template: `nbButton` binds the same attribute to its own `disabled`, and of the
 * two the one of a directive is written after the one of the component.
 */
@Directive({
	selector: 'button[ngxSubscriptionInactive]',
	host: { '[attr.aria-disabled]': 'ngxSubscriptionInactive()' }
})
export class SubscriptionInactiveDirective {
	readonly ngxSubscriptionInactive = input.required<boolean>();
}
