import { DeadLetterStatus, ID, IJobDeadLetter, JsonData } from '@gauzy/contracts';

/** The longest reason a discard keeps: the width of `discardedReason`. */
export const JOB_DEAD_LETTER_REASON_MAX_LENGTH = 255;

/** The columns a replay or a discard writes on a dead letter. */
export type IJobDeadLetterTransition = Partial<
	Pick<IJobDeadLetter, 'status' | 'replayedAt' | 'replayedByUserId' | 'discardedAt' | 'discardedReason' | 'metadata'>
>;

/** What a replay records on the row: when, who, and the job it enqueued. */
export interface IJobDeadLetterReplayRecord {
	/** When the job was put back on its queue. */
	replayedAt: Date;
	/** Who replayed it, when somebody did. */
	replayedByUserId?: ID;
	/** The id of the job the replay enqueued, kept as `metadata.replayedJobId`. */
	replayedJobId?: string;
}

/** What a discard records on the row: when, why, and who decided. */
export interface IJobDeadLetterDiscardRecord {
	/** When the failure was dropped. */
	discardedAt: Date;
	/** Why it is not worth retrying. */
	reason: string;
	/** Who decided, when somebody did; kept as `metadata.discardedByUserId`. */
	discardedByUserId?: ID;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
	const isObject = typeof value === 'object' && value !== null;
	return isObject && !Array.isArray(value);
}

function parsedJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/**
 * A JSON column read as an object, whatever shape it arrived in.
 *
 * A JSON column is read whole and may come back as a string on a dialect that stores it as text.
 * Treating that as "no metadata" would drop the detail a row already carries on the next write, so
 * it is parsed here rather than assumed.
 *
 * @param value The stored value.
 * @returns The object it holds, or an empty one.
 */
export function jobDeadLetterJsonObject(value: JsonData | undefined): Record<string, unknown> {
	if (isJsonObject(value)) {
		return value;
	}
	if (typeof value !== 'string') {
		return {};
	}
	if (value.trim().length === 0) {
		return {};
	}
	const parsed = parsedJson(value);
	if (isJsonObject(parsed)) {
		return parsed;
	}
	return {};
}

/**
 * The columns a replay writes: `REPLAYED`, the instant, the actor, and the job it enqueued.
 *
 * `jobId` keeps the id of the job that FAILED — it is half of the tuple that makes one failure one
 * row, and rewriting it would collide with the dead letter of the retry itself. The id the replay
 * enqueued is therefore recorded in `metadata`, beside the rest of the detail.
 *
 * @param deadLetter The row as it was read, for the metadata it already carries.
 * @param replay When, who, and the job it enqueued.
 */
export function jobDeadLetterReplayed(
	deadLetter: Pick<IJobDeadLetter, 'metadata'>,
	replay: IJobDeadLetterReplayRecord
): IJobDeadLetterTransition {
	const metadata = { ...jobDeadLetterJsonObject(deadLetter.metadata) };
	if (replay.replayedJobId) {
		metadata.replayedJobId = replay.replayedJobId;
	}
	const transition: IJobDeadLetterTransition = { status: DeadLetterStatus.REPLAYED, replayedAt: replay.replayedAt };
	if (replay.replayedByUserId) {
		transition.replayedByUserId = replay.replayedByUserId;
	}
	transition.metadata = metadata;
	return transition;
}

/**
 * The columns a discard writes: `DISCARDED`, the instant, the reason, and the actor.
 *
 * §3.22 declares no column for who discarded a row, and a name is not worth a second column: the
 * decision and its reason are the record, and the actor is kept beside them in `metadata`.
 *
 * @param deadLetter The row as it was read, for the metadata it already carries.
 * @param discard When, why, and who decided.
 */
export function jobDeadLetterDiscarded(
	deadLetter: Pick<IJobDeadLetter, 'metadata'>,
	discard: IJobDeadLetterDiscardRecord
): IJobDeadLetterTransition {
	const transition: IJobDeadLetterTransition = {
		status: DeadLetterStatus.DISCARDED,
		discardedAt: discard.discardedAt,
		discardedReason: discard.reason.slice(0, JOB_DEAD_LETTER_REASON_MAX_LENGTH)
	};
	if (discard.discardedByUserId) {
		transition.metadata = {
			...jobDeadLetterJsonObject(deadLetter.metadata),
			discardedByUserId: discard.discardedByUserId
		};
	}
	return transition;
}
