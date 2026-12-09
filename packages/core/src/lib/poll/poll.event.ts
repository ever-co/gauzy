import { IEvent } from '@nestjs/cqrs';
import { BaseEntityEnum, ID } from '@gauzy/contracts';

/** What happened to the poll a {@link PollEvent} names: `changed` is a ballot cast, changed or withdrawn. */
export type PollEventType = 'created' | 'changed' | 'closed' | 'deleted';

/** The members of a poll an event carries: enough to say which host's poll changed, never a ballot or a voter. */
export interface IPollEventPoll {
	id: ID;
	entity: BaseEntityEnum;
	entityId: ID;
	tenantId?: ID;
	organizationId?: ID | null;
}

/**
 * Published on the CQRS event bus by `PollService` after a poll is created, voted on, closed or deleted, for a host that
 * tells its readers (a chat message's conversation). A subscriber reads the poll again through the poll module, which
 * applies the host's policy and hides what the reader may not see.
 */
export class PollEvent implements IEvent {
	constructor(
		public readonly type: PollEventType,
		public readonly poll: IPollEventPoll,
		/** The user whose request caused the change, when known; never stated for a ballot on an anonymous poll. */
		public readonly actorUserId?: ID | null
	) {}
}
