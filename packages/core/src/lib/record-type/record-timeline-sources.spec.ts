import { Inject, Injectable, Optional } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
	ActorTypeEnum,
	IRecordRef,
	IRecordTimelineEntry,
	IRecordTimelineQuery,
	IRecordTimelineSource,
	RecordTimelineOrderEnum
} from '@gauzy/contracts';
import {
	provideRecordTimelineSources,
	RECORD_TIMELINE_SOURCES,
	RecordTimelineSources,
	recordTimelineSourcesOf
} from './record-timeline-sources';

const DEAL: IRecordRef = { recordType: 'acme-crm.deal', recordId: 'd0000000-0000-4000-8000-000000000001' };
const LEAD: IRecordRef = { recordType: 'acme-crm.lead', recordId: 'l0000000-0000-4000-8000-000000000001' };
const MARIE_USER = 'u0000000-0000-4000-8000-000000000001';

const QUERY: IRecordTimelineQuery = {
	limit: 20,
	order: RecordTimelineOrderEnum.NEWEST_FIRST,
	viewer: {
		tenantId: 't0000000-0000-4000-8000-000000000001',
		organizationId: 'o0000000-0000-4000-8000-000000000001',
		userId: MARIE_USER
	}
};

/** The comments of a record, as a package holding comments would contribute them. */
@Injectable()
class CommentTimelineSource implements IRecordTimelineSource {
	readonly key = 'comment';
	readonly kinds = ['comment', 'note'];

	async list(ref: IRecordRef): Promise<IRecordTimelineEntry[]> {
		if (ref.recordId !== DEAL.recordId) {
			return [];
		}
		return [
			{
				id: 'comment:c1',
				kind: 'note',
				occurredAt: new Date('2026-11-20T09:00:00Z'),
				title: 'Marie added a note',
				body: 'Acme wants the yearly plan.',
				actor: { type: ActorTypeEnum.User, userId: MARIE_USER },
				isPinned: true
			}
		];
	}
}

/** The calls of a record, carried over from the lead the deal came from. */
@Injectable()
class CallTimelineSource implements IRecordTimelineSource {
	readonly key = 'call';
	readonly kinds = ['call'];

	async list(ref: IRecordRef, query: IRecordTimelineQuery): Promise<IRecordTimelineEntry[]> {
		const asksForCalls = !query.kinds || query.kinds.includes('call');
		if (!asksForCalls) {
			return [];
		}
		return [
			{
				id: 'call:k1',
				kind: 'call',
				occurredAt: new Date('2026-11-18T14:30:00Z'),
				title: 'Call with Acme, 12 minutes',
				actor: { type: ActorTypeEnum.User, userId: MARIE_USER },
				via: LEAD,
				data: { durationSeconds: 720, direction: 'outbound' }
			}
		];
	}
}

/** Another source under the key `comment`. */
@Injectable()
class SecondCommentTimelineSource implements IRecordTimelineSource {
	readonly key = 'comment';
	readonly kinds = ['comment'];

	async list(): Promise<IRecordTimelineEntry[]> {
		return [];
	}
}

/** What a timeline reader (the merger of the record views plugin, later) does with the slot. */
@Injectable()
class TimelineReader {
	constructor(@Optional() @Inject(RECORD_TIMELINE_SOURCES) private readonly bound?: RecordTimelineSources) {}

	async entriesOf(ref: IRecordRef, query: IRecordTimelineQuery): Promise<IRecordTimelineEntry[]> {
		const pages = await Promise.all(recordTimelineSourcesOf(this.bound).map((source) => source.list(ref, query)));
		return pages.flat();
	}
}

describe('RECORD_TIMELINE_SOURCES', () => {
	it('reads no source when nothing is bound, one when one is, and a list in its order', () => {
		const comments = new CommentTimelineSource();
		const calls = new CallTimelineSource();

		expect(recordTimelineSourcesOf(undefined)).toEqual([]);
		expect(recordTimelineSourcesOf(null)).toEqual([]);
		expect(recordTimelineSourcesOf(comments)).toEqual([comments]);
		expect(recordTimelineSourcesOf([calls, comments])).toEqual([calls, comments]);
	});

	it('refuses two sources with one key, whose entry ids would collide', () => {
		expect(() => recordTimelineSourcesOf([new CommentTimelineSource(), new SecondCommentTimelineSource()])).toThrow(
			'Two record timeline sources share the key "comment".'
		);
	});

	it('takes entries from two sources of two packages, with no record views plugin loaded', async () => {
		const module = await Test.createTestingModule({
			providers: [
				CommentTimelineSource,
				CallTimelineSource,
				provideRecordTimelineSources([CommentTimelineSource, CallTimelineSource]),
				TimelineReader
			]
		}).compile();

		const entries = await module.get(TimelineReader).entriesOf(DEAL, QUERY);

		expect(entries.map((entry) => entry.id)).toEqual(['comment:c1', 'call:k1']);
		expect(entries[1]).toEqual(expect.objectContaining({ kind: 'call', via: LEAD }));
	});

	it('passes the query to every source', async () => {
		const module = await Test.createTestingModule({
			providers: [
				CommentTimelineSource,
				CallTimelineSource,
				provideRecordTimelineSources([CommentTimelineSource, CallTimelineSource]),
				TimelineReader
			]
		}).compile();

		const entries = await module.get(TimelineReader).entriesOf(DEAL, { ...QUERY, kinds: ['note'] });

		expect(entries.map((entry) => entry.id)).toEqual(['comment:c1']);
	});

	it('boots with nothing bound, and the timeline then has no entries', async () => {
		const module = await Test.createTestingModule({ providers: [TimelineReader] }).compile();

		expect(await module.get(TimelineReader).entriesOf(DEAL, QUERY)).toEqual([]);
	});

	it('stops the boot when two bound sources share a key', async () => {
		await expect(
			Test.createTestingModule({
				providers: [
					CommentTimelineSource,
					SecondCommentTimelineSource,
					provideRecordTimelineSources([CommentTimelineSource, SecondCommentTimelineSource])
				]
			}).compile()
		).rejects.toThrow('Two record timeline sources share the key "comment".');
	});
});
