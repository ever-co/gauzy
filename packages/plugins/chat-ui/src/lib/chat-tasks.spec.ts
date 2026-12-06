import { ChatConversationKindEnum, ChatTaskReferenceKindEnum, ChatVisibilityEnum, IChatConversationWithState, IChatMessageWithRelations, TaskStatusEnum } from '@gauzy/contracts';
import {
	conversationChoices,
	isDayOnlyDue,
	isTaskOverdue,
	plainTaskDescription,
	sendToChatBody,
	statusChoicesOf,
	taskEstimateLabel,
	taskDueMoment,
	taskStatusColor,
	taskSummaryOf,
	taskTitleFromBody,
	toggledAssignees,
	withTaskReference
} from './chat-tasks';
import { ChatPerson } from './chat-ui.helpers';

const ANNA = '11111111-1111-4111-8111-111111111111';
const people = new Map<string, ChatPerson>([[ANNA, { employeeId: ANNA, userId: 'u1', name: 'Anna', imageUrl: null }]]);

function conversation(id: string, name: string, extra: Partial<IChatConversationWithState> = {}): IChatConversationWithState {
	return {
		id,
		kind: ChatConversationKindEnum.CHANNEL,
		name,
		visibility: ChatVisibilityEnum.PUBLIC,
		position: 0,
		isDefault: false,
		messageCount: 0,
		memberCount: 2,
		state: { conversationId: id, role: 'member', notifyLevel: 'all', isFavorite: false, unreadCount: 0, mentionCount: 0, lastReadMessageId: null, lastReadAt: null },
		...extra
	} as IChatConversationWithState;
}

describe('chat tasks', () => {
	it('names a task by its project key and number, its title and its status column', () => {
		expect(taskSummaryOf({ id: 't1', title: ' Fix login ', number: 142, prefix: 'gz', status: TaskStatusEnum.OPEN, taskStatus: { name: 'In review' } as never })).toEqual({
			id: 't1',
			key: 'GZ-142',
			title: 'Fix login',
			status: 'In review',
			statusId: null,
			statusColor: null,
			priority: null,
			assigneeIds: [],
			projectId: null,
			organizationId: null,
			projectName: null,
			issueType: null,
			size: null,
			dueDate: null,
			resolvedAt: null,
			finished: false,
			estimate: null,
			description: null
		});
		expect(taskSummaryOf({ id: 't2', title: 'No prefix', number: 7, status: TaskStatusEnum.OPEN })).toMatchObject({ key: '#7', status: TaskStatusEnum.OPEN });
		expect(taskSummaryOf({ id: 't3', title: 'Draft' })).toMatchObject({ key: null, status: null });
	});

	it('reads what a card changes: the status record, the priority, the assignees, the project', () => {
		expect(
			taskSummaryOf({
				id: 't1',
				title: 'Fix login',
				status: TaskStatusEnum.OPEN,
				taskStatus: { id: 's1', name: 'Open' } as never,
				priority: 'high' as never,
				members: [{ id: 'e1' }, { id: 'e2' }, {}] as never,
				projectId: 'p1',
				organizationId: 'o1'
			})
		).toMatchObject({ status: 'Open', statusId: 's1', priority: 'high', assigneeIds: ['e1', 'e2'], projectId: 'p1', organizationId: 'o1' });
		expect(taskSummaryOf({ id: 't2', title: 'x', taskStatusId: 's2' } as never).statusId).toBe('s2');
	});

	it('reads what a card shows besides: the project, type, size, dates, estimate and description', () => {
		expect(
			taskSummaryOf({
				id: 't1',
				title: 'Fix login',
				status: TaskStatusEnum.OPEN,
				taskStatus: null as never,
				project: { name: ' Website ' } as never,
				issueType: 'Bug' as never,
				size: 'large' as never,
				dueDate: new Date('2026-01-15T00:00:00.000Z'),
				estimate: 5400,
				description: '<p>The <b>login</b> page&nbsp;loops.</p>'
			})
		).toMatchObject({ projectName: 'Website', issueType: 'Bug', size: 'large', dueDate: '2026-01-15T00:00:00.000Z', resolvedAt: null, estimate: 5400, description: 'The login page loops.' });
		expect(taskSummaryOf({ id: 't2', title: 'x', estimate: 0, dueDate: 'not a date' as never })).toMatchObject({ estimate: null, dueDate: null });
	});

	it('tints a status only with a colour it can read', () => {
		expect(taskStatusColor('#1e40af')).toBe('#1e40af');
		expect(taskStatusColor('fde68a')).toBe('#fde68a');
		expect(taskStatusColor('rgb(30, 64, 175)')).toBe('rgb(30, 64, 175)');
		expect(taskStatusColor('red; background: url(x)')).toBeNull();
		expect(taskStatusColor(null)).toBeNull();
	});

	it('keeps the colour of the status records it offers', () => {
		expect(statusChoicesOf([{ id: 's1', name: 'Open', order: 1, color: '#fff' }], 'Open')).toEqual([{ name: 'Open', id: 's1', color: '#fff' }]);
	});

	it('turns a description into short plain text', () => {
		expect(plainTaskDescription('<p>One &amp; two</p><script>alert(1)</script><ul><li>three</li></ul>')).toBe('One & two three');
		expect(plainTaskDescription('<p> </p>')).toBeNull();
		expect(plainTaskDescription(null)).toBeNull();
		expect(plainTaskDescription('abcdefghij', 5)).toBe('abcd…');
	});

	it('writes an estimate as hours and minutes', () => {
		expect(taskEstimateLabel(9000)).toBe('2h 30m');
		expect(taskEstimateLabel(7200)).toBe('2h');
		expect(taskEstimateLabel(2700)).toBe('45m');
		expect(taskEstimateLabel(20)).toBe('1m');
		expect(taskEstimateLabel(0)).toBeNull();
		expect(taskEstimateLabel(null)).toBeNull();
	});

	it('is overdue past its due date unless resolved', () => {
		const now = new Date('2026-02-01T00:00:00.000Z').getTime();
		expect(isTaskOverdue({ dueDate: '2026-01-15T00:00:00.000Z', resolvedAt: null }, now)).toBe(true);
		expect(isTaskOverdue({ dueDate: '2026-01-15T00:00:00.000Z', resolvedAt: '2026-01-10T00:00:00.000Z' }, now)).toBe(false);
		expect(isTaskOverdue({ dueDate: '2026-03-01T00:00:00.000Z', resolvedAt: null }, now)).toBe(false);
		expect(isTaskOverdue({ dueDate: null }, now)).toBe(false);
		// Finished by its status, though a status change writes no resolved date.
		expect(isTaskOverdue({ dueDate: '2026-01-15T00:00:00.000Z', resolvedAt: null, finished: true }, now)).toBe(false);
	});

	it('keeps a task due on a picked day open for all of that day in the reader time zone', () => {
		const picked = '2026-01-15T00:00:00.000Z';
		const endOfDay = new Date(2026, 0, 16).getTime(); // the next local midnight after the picked day
		expect(isDayOnlyDue(picked)).toBe(true);
		expect(taskDueMoment(picked)).toBe(endOfDay);
		expect(isTaskOverdue({ dueDate: picked, resolvedAt: null }, new Date(2026, 0, 15, 23, 59).getTime())).toBe(false);
		expect(isTaskOverdue({ dueDate: picked, resolvedAt: null }, endOfDay)).toBe(true);
	});

	it('makes a due moment that is not a picked day due at that moment', () => {
		const moment = '2026-01-15T14:30:00.000Z';
		expect(isDayOnlyDue(moment)).toBe(false);
		expect(taskDueMoment(moment)).toBe(Date.parse(moment));
		expect(isTaskOverdue({ dueDate: moment, resolvedAt: null }, Date.parse(moment) - 1)).toBe(false);
		expect(isTaskOverdue({ dueDate: moment, resolvedAt: null }, Date.parse(moment))).toBe(true);
		expect(Number.isNaN(taskDueMoment(null))).toBe(true);
	});

	it('reads a task as finished by its done status record, or its done, completed or cancelled status', () => {
		expect(taskSummaryOf({ id: 't1', title: 'x', status: 'in-progress' as never, taskStatus: { name: 'Shipped', isDone: true } as never }).finished).toBe(true);
		expect(taskSummaryOf({ id: 't2', title: 'x', status: TaskStatusEnum.COMPLETED, taskStatus: null as never }).finished).toBe(true);
		expect(taskSummaryOf({ id: 't3', title: 'x', status: TaskStatusEnum.CANCELLED, taskStatus: null as never }).finished).toBe(true);
		expect(taskSummaryOf({ id: 't4', title: 'x', status: TaskStatusEnum.OPEN, taskStatus: { name: 'Open', isDone: false } as never }).finished).toBe(false);
	});

	it("offers the project's statuses in their order, each name once, and never hides the task's own", () => {
		const records = [
			{ id: 's2', name: 'In Review', order: 2 },
			{ id: 's1', name: 'Open', order: 1 },
			{ id: 's3', name: 'open', order: 3 },
			{ id: 's4', value: 'done', order: 4 },
			{ id: null, name: '  ', order: 0 }
		];
		expect(statusChoicesOf(records, 'Open')).toEqual([
			{ name: 'Open', id: 's1' },
			{ name: 'In Review', id: 's2' },
			{ name: 'done', id: 's4' }
		]);
		expect(statusChoicesOf(records, 'Blocked')[0]).toEqual({ name: 'Blocked', id: null });
		expect(statusChoicesOf([], null)).toEqual([]);
	});

	it('adds or takes off one assignee at a time, keeping the others', () => {
		expect(toggledAssignees(['e1', 'e2'], 'e3')).toEqual(['e1', 'e2', 'e3']);
		expect(toggledAssignees(['e1', 'e2', 'e1'], 'e1')).toEqual(['e2']);
		expect(toggledAssignees(undefined, 'e1')).toEqual(['e1']);
	});

	describe('taskTitleFromBody', () => {
		it('takes the first line of text, mentions as names and Markdown marks taken off', () => {
			expect(taskTitleFromBody(`\n> **Ask** <@${ANNA}> about the [report](https://example.com)\nmore`, people, new Map())).toBe('Ask @Anna about the report');
			expect(taskTitleFromBody('- `deploy` the API\n', people, new Map())).toBe('deploy the API');
			expect(taskTitleFromBody('```\ncode only\n```\nThen this', people, new Map())).toBe('Then this');
		});

		it('shortens a long line and gives nothing for an empty message', () => {
			const title = taskTitleFromBody('x'.repeat(300), people, new Map(), 50);
			expect(title).toHaveLength(50);
			expect(title.endsWith('…')).toBe(true);
			expect(taskTitleFromBody('   \n ', people, new Map())).toBe('');
		});
	});

	it('sends the note written beside a task, or else its key and title', () => {
		const task = { id: 't1', key: 'GZ-142', title: 'Fix login', status: null };
		expect(sendToChatBody('  Can someone take this?  ', task)).toBe('Can someone take this?');
		expect(sendToChatBody('', task)).toBe('GZ-142 Fix login');
		expect(sendToChatBody('', { ...task, key: null })).toBe('Fix login');
		expect(sendToChatBody('', null)).toBe('Task');
	});

	it('offers the conversations I am in and that are not archived, favourites first, then the latest', () => {
		const list = [
			conversation('a', 'alpha', { lastMessageAt: new Date('2026-11-01') }),
			conversation('b', 'beta', { lastMessageAt: new Date('2026-11-09') }),
			conversation('c', 'gamma', { state: { ...(conversation('c', 'gamma').state as NonNullable<IChatConversationWithState['state']>), isFavorite: true } }),
			conversation('d', 'delta', { archivedAt: new Date() }),
			conversation('e', 'epsilon', { state: null })
		];
		const titleOf = (item: IChatConversationWithState) => String(item.name);
		expect(conversationChoices(list, '', titleOf).map((item) => item.id)).toEqual(['c', 'b', 'a']);
		expect(conversationChoices(list, 'ALP', titleOf).map((item) => item.id)).toEqual(['a']);
	});

	it('adds a created task to the message once', () => {
		const message = { id: 'm1', taskReferences: [{ messageId: 'm1', taskId: 't0', kind: ChatTaskReferenceKindEnum.MENTION }] } as IChatMessageWithRelations;
		const reference = { messageId: 'm1', taskId: 't1', kind: ChatTaskReferenceKindEnum.CREATED };
		const once = withTaskReference(message, reference);
		expect(once.taskReferences?.map((item) => item.taskId)).toEqual(['t0', 't1']);
		expect(withTaskReference(once, reference)).toBe(once);
		expect(withTaskReference({ id: 'm2' } as IChatMessageWithRelations, reference).taskReferences).toEqual([reference]);
	});
});
