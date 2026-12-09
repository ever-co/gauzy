import type { PluginSettingContribution } from '@gauzy/plugin';

/** The namespace of the switches that put an existing public form behind the shared defence. */
export const PUBLIC_FORM_DEFENCE_SETTING_PREFIX = 'publicFormDefence';

/**
 * The public forms that exist today. Each keeps its current checks and limits and gains the shared defence
 * only once an administrator switches its setting on.
 */
export enum ExistingPublicForm {
	/** Booking an appointment on an employee's public page. */
	APPOINTMENT_BOOKING = 'appointmentBooking',
	/** Asking to join a team. */
	TEAM_JOIN_REQUEST = 'teamJoinRequest',
	/** Creating an account. */
	SIGN_UP = 'signUp',
	/** Answering a shared estimate or invoice link. */
	PUBLIC_INVOICE = 'publicInvoice'
}

/**
 * The setting that switches the shared defence on for an existing public form.
 *
 * @param form The form.
 * @returns The key, `publicFormDefence.<form>`.
 */
export function publicFormDefenceSettingKey(form: ExistingPublicForm): string {
	return `${PUBLIC_FORM_DEFENCE_SETTING_PREFIX}.${form}`;
}

/** One switch, off by default. */
function switchFor(
	form: ExistingPublicForm,
	scope: PluginSettingContribution['scope'],
	description: string
): PluginSettingContribution {
	return { key: publicFormDefenceSettingKey(form), type: 'boolean', default: false, scope, description };
}

/**
 * The switches of the existing public forms, all off. Sign-up happens before any organization exists, so
 * its switch is read for the whole installation or tenant.
 */
export const PUBLIC_FORM_DEFENCE_SETTINGS: readonly PluginSettingContribution[] = Object.freeze([
	switchFor(
		ExistingPublicForm.APPOINTMENT_BOOKING,
		'ORGANIZATION',
		'Check public appointment bookings with the shared public form defence.'
	),
	switchFor(
		ExistingPublicForm.TEAM_JOIN_REQUEST,
		'ORGANIZATION',
		'Check requests to join a team with the shared public form defence.'
	),
	switchFor(ExistingPublicForm.SIGN_UP, 'TENANT', 'Check sign-ups with the shared public form defence.'),
	switchFor(
		ExistingPublicForm.PUBLIC_INVOICE,
		'ORGANIZATION',
		'Check answers to shared estimate and invoice links with the shared public form defence.'
	)
]);

/**
 * True only for a switch that is on: a stored `true`, as the settings store decodes a boolean, or its text.
 * Anything else, absent included, leaves the form as it is today.
 *
 * @param value The resolved value of the form's setting.
 */
export function isPublicFormDefenceSwitchedOn(value: unknown): boolean {
	return value === true || value === 'true';
}
