import { IPagination, IUser, PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '@gauzy/core';
import { publicPublisher } from './public-plugin-publisher';

/** The relations of a subscription or of a tenant's plugin that load the whole user row of a colleague. */
const PERSON_RELATIONS = ['subscriber', 'approvedBy'] as const;
const PEOPLE_RELATIONS = ['allowedUsers', 'deniedUsers'] as const;

/** The permissions the list of a plugin's users asks for. */
const USER_LIST_PERMISSIONS = [PermissionsEnum.PLUGIN_ASSIGN_ACCESS, PermissionsEnum.PLUGIN_CONFIGURE];

type PluginRecord = Record<string, unknown>;

/**
 * Subscriptions and tenant plugins as a holder of `PLUGIN_VIEW` reads them.
 *
 * Every role holds that permission, and these reads load whole user rows: e-mail, phone number, last sign-in,
 * preferences. Whoever may list a plugin's users keeps them. Anyone else gets a colleague's name and avatar, and their
 * own row whole. The records are changed in place, so the entities keep their class.
 *
 * @param answer - A record, a list of records or a page of them.
 */
export function withPublicColleagues<T>(answer: T): T {
	if (!RequestContext.hasAnyPermission(USER_LIST_PERMISSIONS)) {
		recordsOf(answer).forEach(reduceColleagues);
	}
	return answer;
}

function recordsOf(answer: unknown): PluginRecord[] {
	if (Array.isArray(answer)) {
		return answer;
	}
	const items = (answer as IPagination<PluginRecord> | null)?.items;
	if (Array.isArray(items)) {
		return items;
	}
	return answer ? [answer as PluginRecord] : [];
}

function reduceColleagues(record: PluginRecord): void {
	for (const relation of PERSON_RELATIONS) {
		if (record[relation]) {
			record[relation] = publicColleague(record[relation] as IUser);
		}
	}
	for (const relation of PEOPLE_RELATIONS) {
		const people = record[relation];
		if (Array.isArray(people)) {
			record[relation] = people.map(publicColleague);
		}
	}
}

function publicColleague(user: IUser) {
	const isCaller = user.id === RequestContext.currentUserId();
	return isCaller ? user : publicPublisher(user);
}
