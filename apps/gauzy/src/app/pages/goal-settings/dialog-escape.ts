import { DestroyRef, DOCUMENT, inject } from '@angular/core';

/** The popups Escape closes before the dialog they were opened from: the panels of the selects. */
const POPUPS = 'nb-option-list, ng-dropdown-panel';

/**
 * Dismisses a dialog on Escape, unless the key press was for a select's popup. To be called in an injection context,
 * by a dialog opened with `closeOnEsc: false`: the dialog's own Escape also answers the press that closes a popup.
 *
 * A popup closes as the key goes down, so whether one is open is read before it can (hence the capture), and the
 * dialog is dismissed as the same key comes up.
 *
 * @param dismiss Dismisses the dialog.
 */
export function dismissOnEscape(dismiss: () => void): void {
	const document = inject(DOCUMENT);
	let pressed = false;

	const onKeydown = (event: KeyboardEvent) => {
		// A key held down repeats, after its first press has closed the popup.
		if (event.key === 'Escape' && !event.repeat) {
			pressed = !event.isComposing && !document.querySelector(POPUPS);
		}
	};
	const onKeyup = (event: KeyboardEvent) => {
		if (event.key === 'Escape' && pressed) {
			pressed = false;
			dismiss();
		}
	};

	document.addEventListener('keydown', onKeydown, { capture: true });
	document.addEventListener('keyup', onKeyup);
	inject(DestroyRef).onDestroy(() => {
		document.removeEventListener('keydown', onKeydown, { capture: true });
		document.removeEventListener('keyup', onKeyup);
	});
}
