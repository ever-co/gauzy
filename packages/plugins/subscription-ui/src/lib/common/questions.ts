import { REASON_MAX_LENGTH } from '../subscription-ui.constants';

/** The text fields of the questions: a reason that has to be given, and one that may be. */
export const REASON_REQUIRED = {
	labelKey: 'SUBSCRIPTIONS.DIALOG.REASON',
	maxLength: REASON_MAX_LENGTH,
	requiredKey: 'SUBSCRIPTIONS.DIALOG.REASON_REQUIRED'
};
export const REASON_OPTIONAL = { labelKey: 'SUBSCRIPTIONS.DIALOG.REASON_OPTIONAL', maxLength: REASON_MAX_LENGTH };

/** What a change is called in the texts of the app. */
export type ChangeName =
	'ACTIVATE' | 'PAUSE' | 'RESUME' | 'CANCEL' | 'UNDO_CANCELLATION' | 'EXPIRE' | 'PAY' | 'WAIVE' | 'REFUND';

/** What the words of a question name. A function where it can change while the question is open. */
export type QuestionParams = Record<string, unknown> | (() => Record<string, unknown>);

/** The changes that take something away for good. */
const DANGEROUS: readonly ChangeName[] = ['CANCEL', 'EXPIRE', 'WAIVE'];

/**
 * The words a change is asked with. A button that only says "Cancel" would read as leaving the dialog, so that one
 * says more.
 */
export function questionWords(change: ChangeName, params: QuestionParams = {}) {
	const words = `SUBSCRIPTIONS.ACTIONS.${change}`;
	return {
		titleKey: `${words}.TITLE`,
		messageKey: `${words}.MESSAGE`,
		confirmKey: change === 'CANCEL' ? `${words}.CONFIRM` : `${words}.BUTTON`,
		danger: DANGEROUS.includes(change),
		params
	};
}
