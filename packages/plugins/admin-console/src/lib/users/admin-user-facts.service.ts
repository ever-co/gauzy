import { Injectable } from '@nestjs/common';
import { ID, IUserSignInFacts, IUserSignInFactsSource } from '@gauzy/contracts';
import { FeatureService } from '@gauzy/core';
import { AdminConsoleFeatures } from '../admin-console.features';
import { firstInvitesByUser, peopleToRead, signInFactsOf } from './admin-user-facts';
import { AdminUserFactsReader } from './admin-user-facts.reader';
import { IAdminFactsUser } from './admin-user-facts.types';

function byId(users: IAdminFactsUser[]): Map<ID, IAdminFactsUser> {
	return new Map(users.map((user) => [user.id, user]));
}

/**
 * The sign-in facts of the users page (last sign-in, user type, the invitation a user joined through), answered to
 * the user list routes under `USER_SIGN_IN_FACTS`.
 *
 * Answered only for a tenant with `FEATURE_ADMIN_CONSOLE` on: with it off, a list asking for the facts gets none and
 * answers as it always has. A listed user the caller's scope does not reach is left out.
 */
@Injectable()
export class AdminUserFactsService implements IUserSignInFactsSource {
	constructor(
		private readonly reader: AdminUserFactsReader,
		private readonly features: FeatureService
	) {}

	async factsFor(userIds: ID[]): Promise<IUserSignInFacts[]> {
		if (userIds.length === 0) {
			return [];
		}
		const isConsoleOn = await this.features.isFeatureEnabled(AdminConsoleFeatures.ADMIN_CONSOLE);
		if (!isConsoleOn) {
			return [];
		}
		const [invites, agentUserIds] = await Promise.all([
			this.reader.acceptedInvites(userIds),
			this.reader.agentUserIds(userIds)
		]);
		const firstInvites = firstInvitesByUser(invites);
		const people = byId(await this.reader.usersByIds(peopleToRead(userIds, firstInvites)));
		const inputs = { people, agentUserIds: new Set(agentUserIds), firstInvites };
		const listed = userIds.filter((id) => people.has(id));
		return listed.map((id) => signInFactsOf(people.get(id), inputs));
	}
}
