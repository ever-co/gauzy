/** How one run of a recurrence's occurrence ended. */
export enum RecurrenceRunOutcome {
	/** The occurrence's record was created. */
	CREATED = 'CREATED',
	/** The occurrence was claimed already, by another process or an earlier run: nothing was created. */
	ALREADY_CLAIMED = 'ALREADY_CLAIMED',
	/** The owner may no longer create the record: the recurrence was paused with that reason, nothing was claimed. */
	PAUSED = 'PAUSED',
	/** The creation failed after the claim; the claim was settled as failed. */
	FAILED = 'FAILED'
}

/**
 * The steps of one run, given by the feature that owns the recurrence. The helper decides only their order, which is
 * the same for every recurrence: the owner's permission is read again first, the occurrence is claimed before anything
 * is created, and a claim is always settled.
 */
export interface IRecurrenceRunSteps<TClaim, TCreated> {
	/**
	 * Reads the owner as they are now and answers why they may no longer create the record (the reason the recurrence
	 * is paused with), or `null` when they still may.
	 */
	ownerRefusal(): Promise<string | null>;
	/** Pauses the recurrence with the reason. */
	pause(reason: string): Promise<void>;
	/**
	 * Claims the occurrence, for example by inserting a run row unique on (recurrence, occurrence day); `null` when it
	 * is claimed already, so two processes never create the same occurrence.
	 */
	claim(): Promise<TClaim | null>;
	/** Creates the occurrence's record as the owner. */
	create(claim: TClaim): Promise<TCreated>;
	/** Records how the claimed run ended. */
	settle(claim: TClaim, end: { created?: TCreated; error?: unknown }): Promise<void>;
}

export interface IRecurrenceRunResult<TCreated> {
	outcome: RecurrenceRunOutcome;
	created?: TCreated;
	/** The owner's refusal, when the run paused the recurrence. */
	pauseReason?: string;
	error?: unknown;
}

/**
 * Runs one occurrence of a recurrence: re-reads the owner's permission (pausing with the reason when it is gone),
 * claims the occurrence, creates it, and settles the claim either way.
 */
export async function runRecurrenceOccurrence<TClaim, TCreated>(
	steps: IRecurrenceRunSteps<TClaim, TCreated>
): Promise<IRecurrenceRunResult<TCreated>> {
	const refusal = await steps.ownerRefusal();
	if (refusal) {
		await steps.pause(refusal);
		return { outcome: RecurrenceRunOutcome.PAUSED, pauseReason: refusal };
	}
	const claim = await steps.claim();
	if (claim === null) {
		return { outcome: RecurrenceRunOutcome.ALREADY_CLAIMED };
	}
	let created: TCreated;
	try {
		created = await steps.create(claim);
	} catch (error) {
		await steps.settle(claim, { error });
		return { outcome: RecurrenceRunOutcome.FAILED, error };
	}
	await steps.settle(claim, { created });
	return { outcome: RecurrenceRunOutcome.CREATED, created };
}
