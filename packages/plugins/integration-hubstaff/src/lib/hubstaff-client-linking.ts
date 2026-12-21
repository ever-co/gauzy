import { IHubstaffSyncState } from '@gauzy/contracts';

/** What a run does with a Hubstaff client that has no contact in the organization yet. */
export enum HubstaffClientLinking {
	/** It creates a contact for it, as the sync always did. */
	CREATE = 'create',
	/** It links it to the organization's one client contact of the same name, and creates one when there is none. */
	BY_NAME = 'by-name',
	/** It leaves it for now: linking by name was switched on, and the preview of its first run is not confirmed yet. */
	HOLD = 'hold'
}

/** Why a Hubstaff client was left without a contact. */
export enum HubstaffClientIssue {
	/** Several client contacts of the organization have its name: none of them is picked. */
	SEVERAL_CONTACTS = 'several-contacts-have-its-name',
	/** Linking by name waits for the preview of its first run to be confirmed. */
	LINKING_NOT_CONFIRMED = 'linking-not-confirmed'
}

/**
 * What a run does with new Hubstaff clients, from a connection's options. Linking by name starts once the preview of
 * its first run is confirmed: until then new clients are left, so that no contact is created that linking would have
 * found.
 */
export function clientLinkingOf(
	state: Pick<IHubstaffSyncState, 'linkClientsByName' | 'linkClientsConfirmedAt'>
): HubstaffClientLinking {
	if (!state.linkClientsByName) {
		return HubstaffClientLinking.CREATE;
	}
	return state.linkClientsConfirmedAt ? HubstaffClientLinking.BY_NAME : HubstaffClientLinking.HOLD;
}

/**
 * The key two names are compared by: equal ignoring case and repeated or surrounding spaces. The comparison does not
 * depend on any language: it uses Unicode's own case mapping, never a locale's, and compatible forms of a character
 * (full-width letters, ligatures) count as the same. Lower case is mapped to upper case and back, so a letter whose
 * upper case is two letters keys as those two in either case (`ß` and `ẞ` as `ss`). A name of spaces only has the
 * empty key, which matches nothing.
 */
export function clientNameKey(name: string | null | undefined): string {
	return (name ?? '')
		.normalize('NFKC')
		.toLowerCase()
		.toUpperCase()
		.toLowerCase()
		.normalize('NFKC')
		.replace(/\s+/gu, ' ')
		.trim();
}
