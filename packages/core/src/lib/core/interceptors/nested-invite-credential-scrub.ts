/** What accepts an invitation: the token of its link, and its code. */
const ACCEPT_CREDENTIAL_KEYS: ReadonlyArray<string> = ['token', 'code'];

/**
 * Removes what accepts an invitation from the invitations nested under a user, in place.
 *
 * The invitation list leaves the token out for whoever may not issue the invitation's role, does not manage its teams
 * or may not name its managers (`InviteService.findAllInvites`). Those rules read the roles and the teams, which a row
 * reached through a relation (`invites` of any user, however deep) does not pass by. "Copy invite link" reads the
 * list, so the nested rows go without the credential for everybody.
 *
 * @param node - A plain object of a response body.
 */
export function scrubNestedInviteCredentials(node: Record<string, unknown>): void {
	const { invites } = node;
	if (!Array.isArray(invites)) {
		return;
	}
	for (const invite of invites) {
		if (invite === null || typeof invite !== 'object') {
			continue;
		}
		for (const key of ACCEPT_CREDENTIAL_KEYS) {
			delete invite[key];
		}
	}
}
