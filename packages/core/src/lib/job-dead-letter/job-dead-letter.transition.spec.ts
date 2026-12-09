import { DeadLetterStatus } from '@gauzy/contracts';
import {
	JOB_DEAD_LETTER_REASON_MAX_LENGTH,
	jobDeadLetterDiscarded,
	jobDeadLetterJsonObject,
	jobDeadLetterReplayed
} from './job-dead-letter.transition';

const MARIE = '33333333-3333-4333-8333-333333333333';
const AT = new Date('2026-03-01T09:00:00.000Z');

describe('jobDeadLetterJsonObject', () => {
	it('reads an object as it is, and a JSON text as the object it holds', () => {
		expect(jobDeadLetterJsonObject({ attempt: 3 })).toEqual({ attempt: 3 });
		expect(jobDeadLetterJsonObject('{"attempt":3}')).toEqual({ attempt: 3 });
	});

	it('reads anything else as an empty object', () => {
		expect(jobDeadLetterJsonObject(undefined)).toEqual({});
		expect(jobDeadLetterJsonObject('   ')).toEqual({});
		expect(jobDeadLetterJsonObject('not json')).toEqual({});
		expect(jobDeadLetterJsonObject('[1,2]')).toEqual({});
		expect(jobDeadLetterJsonObject([1, 2] as never)).toEqual({});
	});
});

describe('jobDeadLetterReplayed', () => {
	it('writes REPLAYED, the instant, the actor, and the enqueued job beside the metadata already there', () => {
		const transition = jobDeadLetterReplayed(
			{ metadata: { stack: 'Error: provider down' } },
			{ replayedAt: AT, replayedByUserId: MARIE, replayedJobId: 'dead-letter-replay-1' }
		);

		expect(transition).toEqual({
			status: DeadLetterStatus.REPLAYED,
			replayedAt: AT,
			replayedByUserId: MARIE,
			metadata: { stack: 'Error: provider down', replayedJobId: 'dead-letter-replay-1' }
		});
	});

	it('names no actor and no job when nobody stated them', () => {
		expect(jobDeadLetterReplayed({ metadata: undefined }, { replayedAt: AT })).toEqual({
			status: DeadLetterStatus.REPLAYED,
			replayedAt: AT,
			metadata: {}
		});
	});
});

describe('jobDeadLetterDiscarded', () => {
	it('writes DISCARDED, the instant, the reason, and the actor beside the metadata already there', () => {
		const transition = jobDeadLetterDiscarded(
			{ metadata: '{"stack":"Error: provider down"}' },
			{ discardedAt: AT, reason: 'Customer account closed', discardedByUserId: MARIE }
		);

		expect(transition).toEqual({
			status: DeadLetterStatus.DISCARDED,
			discardedAt: AT,
			discardedReason: 'Customer account closed',
			metadata: { stack: 'Error: provider down', discardedByUserId: MARIE }
		});
	});

	it('leaves the metadata alone when nobody is named, and keeps the reason to the column width', () => {
		const transition = jobDeadLetterDiscarded(
			{ metadata: { stack: 'Error' } },
			{ discardedAt: AT, reason: 'x'.repeat(300) }
		);

		expect(transition.metadata).toBeUndefined();
		expect(transition.discardedReason).toHaveLength(JOB_DEAD_LETTER_REASON_MAX_LENGTH);
	});
});
