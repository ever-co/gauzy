import { WritableSignal } from '@angular/core';
import { Observable, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';
import { PurchasingChoice } from '../purchasing-ui.types';

/**
 * Puts a list into its picker when it arrives, as a step the caller runs. A list that cannot be read is told to
 * `onFailure` and leaves its picker as it is, so the other pickers of the page stay of use.
 */
export function fillChoices(
	picker: WritableSignal<PurchasingChoice[]>,
	choices$: Observable<PurchasingChoice[]>,
	onFailure: () => void = () => undefined
): Observable<() => void> {
	return choices$.pipe(
		map((choices) => () => picker.set(choices)),
		catchError(() => of(onFailure))
	);
}
