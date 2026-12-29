import { decodeSnapshot, encodeSnapshot, ReadSnapshot } from './chat-message.service';

/** The undo of "mark all read" writes, and announces, each row its handle names. The caller sends the handle back. */
describe('the handle that undoes a mark-all-read', () => {
	const row = (id: string, readCount = 0) => ({ id, readCount, mentionCount: 0, lastReadMessageId: null });
	const follow = (id: string) => ({ id, unreadReplies: 1, lastReadReplyAt: null });
	const snapshot = (change: Partial<ReadSnapshot>): ReadSnapshot => ({
		v: 1,
		tenantId: 't1',
		userId: 'u1',
		employeeId: 'e1',
		at: 1,
		rows: [],
		follows: [],
		...change
	});

	it('names each conversation and thread once, however often it is repeated', () => {
		const rows = Array.from({ length: 3000 }, () => row('m1'));
		const follows = Array.from({ length: 3000 }, () => follow('f1'));
		const read = decodeSnapshot(encodeSnapshot(snapshot({ rows, follows })));
		expect(read?.rows).toEqual([row('m1')]);
		expect(read?.follows).toEqual([follow('f1')]);
	});

	it('gives back the handle it wrote as it was', () => {
		const written = snapshot({ rows: [row('m1', 4), row('m2', 7)], follows: [follow('f1'), follow('f2')] });
		expect(decodeSnapshot(encodeSnapshot(written))).toEqual(written);
	});
});
