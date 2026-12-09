import {
	ID,
	IUser,
	IUserSignInFacts,
	IUserSignInFactsQuery,
	IUserSignInFactsSource,
	IUserWithSignInFacts,
	PermissionsEnum
} from '@gauzy/contracts';
import { parseToBoolean } from '@gauzy/utils';
import { RequestContext } from '../core/context';

/**
 * Whether a user list request asks for the sign-in facts (`includeSignInFacts=true`).
 *
 * @param query The request's query.
 * @returns True only when the flag is stated as true.
 */
export function asksForSignInFacts(query?: IUserSignInFactsQuery): boolean {
	return parseToBoolean(query?.includeSignInFacts);
}

/**
 * The list options without the facts flag, so the list is read with exactly the options it was read with before the
 * flag existed.
 *
 * @param options The list options of the request.
 * @returns A copy without `includeSignInFacts`.
 */
export function withoutSignInFactsFlag<O extends object>(options: O): O {
	const read = { ...options } as O & IUserSignInFactsQuery;
	delete read.includeSignInFacts;
	return read;
}

function distinctIdsOf(users: IUser[]): ID[] {
	const ids = users.map((user) => user?.id).filter((id) => Boolean(id));
	return [...new Set(ids)];
}

function factsByUser(facts: IUserSignInFacts[]): Map<ID, IUserSignInFacts> {
	return new Map(facts.map((fact) => [fact.userId, fact]));
}

/**
 * Attaches the sign-in facts to the users of a list the caller already reads, in place: each user keeps its own
 * object and prototype, so its credential columns stay redacted when it is serialized.
 *
 * Nothing is read or attached when no source is bound or the caller does not hold `ORG_USERS_VIEW`. The memberships
 * list answers every member of the tenant; its facts are for the holders of the users page permission only.
 *
 * @param users The users of the list.
 * @param source The bound facts source, if any.
 */
export async function attachSignInFacts(users: IUser[], source?: IUserSignInFactsSource | null): Promise<void> {
	if (!source) {
		return;
	}
	if (!RequestContext.hasPermission(PermissionsEnum.ORG_USERS_VIEW)) {
		return;
	}
	const ids = distinctIdsOf(users);
	if (ids.length === 0) {
		return;
	}
	const facts = factsByUser(await source.factsFor(ids));
	for (const user of users) {
		const fact = facts.get(user?.id);
		if (fact) {
			(user as IUserWithSignInFacts).signInFacts = fact;
		}
	}
}
