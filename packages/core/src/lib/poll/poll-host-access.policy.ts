import { SetMetadata } from '@nestjs/common';
import { BaseEntityEnum, ID, IPoll } from '@gauzy/contracts';

/** The metadata key that marks a provider as an {@link IPollHostAccessPolicy}. */
export const POLL_HOST_ACCESS_POLICY = 'POLL_HOST_ACCESS_POLICY';

/** What the caller asks to do with the polls of a host record. */
export type PollHostAction = 'read' | 'create' | 'vote' | 'close' | 'delete';

/** The host record a poll hangs on, as its policy reports it once the caller may reach it. */
export interface IPollHost {
	id: ID;
	/** The record's organization: a poll added to it is stored in the same one. `null` for a record of the whole tenant. */
	organizationId: ID | null;
}

/**
 * The rule that governs the polls of one kind of host record (a discussion, a chat message, a meeting session).
 *
 * A record type carries polls only when a provider decorated with `@PollHostAccessPolicy()` names it: the poll module
 * discovers it at boot and applies it to every read and write of that type's polls, through `/api/polls` and through
 * `CORE_POLLS` alike. Without one, a poll cannot be added to the type, and one already there reads as missing.
 *
 * `findHost` answers the record when the caller may take `action` on its polls, and `null` when they may not or it does
 * not exist. Every action is asked after `read`: a caller who cannot read the record is answered 404, one who can read it
 * but not act on it 403. `poll` is the poll acted on, for every action but `create`, so that a rule can name its author
 * (`createdByUserId`) or its state.
 */
export interface IPollHostAccessPolicy {
	readonly entity: BaseEntityEnum;
	findHost(action: PollHostAction, entityId: ID, poll?: IPoll): Promise<IPollHost | null>;
}

/**
 * Marks an injectable as the poll host policy of the record type it names. The class implements
 * {@link IPollHostAccessPolicy} and is listed in its own module's providers; nothing else needs wiring.
 */
export const PollHostAccessPolicy = (): ClassDecorator => SetMetadata(POLL_HOST_ACCESS_POLICY, true);
