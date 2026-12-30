/** The deployment's switch for the follow-up of pending invitations. */
export const ADMIN_INVITE_FOLLOW_UP_ENV = 'GAUZY_ADMIN_INVITE_FOLLOW_UP_ENABLED';

/**
 * Whether this process follows up pending invitations: off unless `GAUZY_ADMIN_INVITE_FOLLOW_UP_ENABLED` is exactly
 * `true`. Unset, empty and `false` keep it off silently; any other value keeps it off and is reported once through
 * `warn`, which never repeats the value.
 *
 * The operator decides per process, not a tenant: the reminder's link is the sending process's own `clientBaseUrl`,
 * and any process on the database may claim an invitation, so where several products share one database an invitee
 * of one could be sent a link into another.
 *
 * @param env The variables of the process.
 * @param warn Told of a value that is neither `true` nor `false`.
 */
export function isAdminInviteFollowUpEnabled(
	env: Record<string, string | undefined> = process.env,
	warn: (message: string) => void = () => undefined
): boolean {
	const raw = env[ADMIN_INVITE_FOLLOW_UP_ENV];
	if (raw === undefined || raw === '' || raw === 'false') {
		return false;
	}
	if (raw === 'true') {
		return true;
	}
	warn(`${ADMIN_INVITE_FOLLOW_UP_ENV} is neither "true" nor "false"; invitations are not followed up (the default).`);
	return false;
}
