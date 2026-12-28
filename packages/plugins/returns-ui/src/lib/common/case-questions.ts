import { NOTE_MAX_LENGTH, REASON_MAX_LENGTH } from '../returns-ui.constants';

/** The text fields of the questions: a reason that has to be given, one that may be, and a note. */
export const REASON_REQUIRED = {
	labelKey: 'RETURNS.DIALOG.REASON',
	maxLength: REASON_MAX_LENGTH,
	requiredKey: 'RETURNS.DIALOG.REASON_REQUIRED'
};
export const REASON_OPTIONAL = { labelKey: 'RETURNS.DIALOG.REASON_OPTIONAL', maxLength: REASON_MAX_LENGTH };
export const NOTE_OPTIONAL = { labelKey: 'RETURNS.DIALOG.NOTE', maxLength: NOTE_MAX_LENGTH };

/** What a change is called: the same for a return, a claim and an exchange. */
export type ChangeName = 'APPROVE' | 'REJECT' | 'CANCEL' | 'CLOSE' | 'REFUND';

/**
 * The words a change is asked with. What it leads to is said by the page (`messages`, for example
 * `RETURNS.CLAIMS.REJECT`). A button that only says "Cancel" would read as leaving the dialog, so that one says more.
 */
export function questionWords(change: ChangeName, messages: string, params: Record<string, unknown>) {
	const words = `RETURNS.ACTIONS.${change}`;
	return {
		titleKey: `${words}.TITLE`,
		messageKey: `${messages}.MESSAGE`,
		confirmKey: change === 'CANCEL' ? `${words}.CONFIRM` : `${words}.BUTTON`,
		danger: change === 'REJECT' || change === 'CANCEL',
		params
	};
}
