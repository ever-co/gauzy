import { IRecurrenceRunSteps, RecurrenceRunOutcome, runRecurrenceOccurrence } from './recurrence-run.helper';

interface IClaim {
	runId: string;
}

/** The steps of a run over an in-memory run table unique on the occurrence day, recording what each step did. */
function stepsFor(options: { refusal?: string | null; claimedDays?: string[]; createFails?: boolean } = {}) {
	const claimedDays = new Set(options.claimedDays ?? []);
	const calls: string[] = [];
	const steps: IRecurrenceRunSteps<IClaim, { invoiceId: string }> = {
		ownerRefusal: async () => {
			calls.push('ownerRefusal');
			return options.refusal ?? null;
		},
		pause: async (reason) => {
			calls.push(`pause: ${reason}`);
		},
		claim: async () => {
			calls.push('claim');
			if (claimedDays.has('2026-03-01')) {
				return null;
			}
			claimedDays.add('2026-03-01');
			return { runId: 'run-2026-03-01' };
		},
		create: async (claim) => {
			calls.push(`create ${claim.runId}`);
			if (options.createFails) {
				throw new Error('The customer has no billing address.');
			}
			return { invoiceId: 'INV-0042' };
		},
		settle: async (claim, end) => {
			let how = 'created';
			if (end.error) {
				how = 'failed';
			}
			calls.push(`settle ${claim.runId} ${how}`);
		}
	};
	return { steps, calls };
}

describe('running one occurrence of a recurrence', () => {
	it('claims the occurrence before creating it, then settles the claim', async () => {
		const { steps, calls } = stepsFor();

		const result = await runRecurrenceOccurrence(steps);

		expect(result).toEqual({ outcome: RecurrenceRunOutcome.CREATED, created: { invoiceId: 'INV-0042' } });
		expect(calls).toEqual(['ownerRefusal', 'claim', 'create run-2026-03-01', 'settle run-2026-03-01 created']);
	});

	it('creates nothing when the occurrence is claimed already', async () => {
		const { steps, calls } = stepsFor({ claimedDays: ['2026-03-01'] });

		const result = await runRecurrenceOccurrence(steps);

		expect(result).toEqual({ outcome: RecurrenceRunOutcome.ALREADY_CLAIMED });
		expect(calls).toEqual(['ownerRefusal', 'claim']);
	});

	it('creates an occurrence once when two runs race for it', async () => {
		const { steps, calls } = stepsFor();

		const results = await Promise.all([runRecurrenceOccurrence(steps), runRecurrenceOccurrence(steps)]);

		const outcomes = results.map((result) => result.outcome).sort();
		expect(outcomes).toEqual([RecurrenceRunOutcome.ALREADY_CLAIMED, RecurrenceRunOutcome.CREATED]);
		expect(calls.filter((call) => call.startsWith('create'))).toHaveLength(1);
	});

	it('pauses the recurrence with the owner’s refusal and claims nothing', async () => {
		const { steps, calls } = stepsFor({ refusal: 'Marie can no longer create invoices in Acme West.' });

		const result = await runRecurrenceOccurrence(steps);

		expect(result).toEqual({
			outcome: RecurrenceRunOutcome.PAUSED,
			pauseReason: 'Marie can no longer create invoices in Acme West.'
		});
		expect(calls).toEqual(['ownerRefusal', 'pause: Marie can no longer create invoices in Acme West.']);
	});

	it('settles the claim as failed when the creation fails, and reports the error', async () => {
		const { steps, calls } = stepsFor({ createFails: true });

		const result = await runRecurrenceOccurrence(steps);

		expect(result.outcome).toBe(RecurrenceRunOutcome.FAILED);
		expect((result.error as Error).message).toBe('The customer has no billing address.');
		expect(calls).toEqual(['ownerRefusal', 'claim', 'create run-2026-03-01', 'settle run-2026-03-01 failed']);
	});
});
