import { IUserSigninWorkspaceResponse } from '@gauzy/contracts';

type IAddressConfirmation = Pick<IUserSigninWorkspaceResponse, 'awaitsAddressConfirmation' | 'canSendConfirmationLink'>;

/**
 * Whether to ask the user to confirm their address next to the list of their workspaces.
 *
 * Where the API sends no confirmation link there is nothing to offer, so nothing is asked.
 *
 * @param response - The answer of `GET /auth/workspaces`; an older API leaves both fields out.
 * @returns Whether the list is incomplete and a link can complete it.
 */
export function asksToConfirmAddress(response: IAddressConfirmation): boolean {
	const isIncomplete = response.awaitsAddressConfirmation === true;
	const canSendLink = response.canSendConfirmationLink === true;
	return isIncomplete && canSendLink;
}
