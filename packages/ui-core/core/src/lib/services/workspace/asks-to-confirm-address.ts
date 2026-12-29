import { IUserSigninWorkspaceResponse } from '@gauzy/contracts';

/** What the list of workspaces says about the user's address; an API that knows neither field leaves both out. */
export type IAddressConfirmation = Pick<
	IUserSigninWorkspaceResponse,
	'awaitsAddressConfirmation' | 'canSendConfirmationLink'
>;

/**
 * Whether to ask the user to confirm their address next to the list of their workspaces.
 *
 * Where the API sends no confirmation link there is nothing to offer, so nothing is asked.
 *
 * @param confirmation - What the list of workspaces says about the user's address.
 * @returns Whether the list is incomplete and a link can complete it.
 */
export function asksToConfirmAddress(confirmation: IAddressConfirmation): boolean {
	const isIncomplete = confirmation.awaitsAddressConfirmation === true;
	const canSendLink = confirmation.canSendConfirmationLink === true;
	return isIncomplete && canSendLink;
}
