import { TaskTypeEnum } from '@gauzy/contracts';
import { DEFAULT_GLOBAL_ISSUE_TYPES } from './default-global-issue-types';

/**
 * The default issue types are seeded for the whole system and copied to every new organization, project and team. The
 * issue type of helpdesk tickets is not one of them: only a support project gets it.
 */
describe('the default issue types', () => {
	it('are the five every organization always got, with epic as the default', () => {
		expect(DEFAULT_GLOBAL_ISSUE_TYPES.map(({ name, value }) => ({ name, value }))).toEqual([
			{ name: 'Bug', value: 'bug' },
			{ name: 'Story', value: 'story' },
			{ name: 'Task', value: 'task' },
			{ name: 'Memo', value: 'memo' },
			{ name: 'Epic', value: 'epic' }
		]);
		expect(DEFAULT_GLOBAL_ISSUE_TYPES.filter(({ isDefault }) => isDefault).map(({ value }) => value)).toEqual([
			'epic'
		]);
	});

	it('leave out the issue type of helpdesk tickets', () => {
		expect(TaskTypeEnum.TICKET).toBe('ticket');
		expect(DEFAULT_GLOBAL_ISSUE_TYPES.map(({ value }) => value)).not.toContain(TaskTypeEnum.TICKET);
	});
});
