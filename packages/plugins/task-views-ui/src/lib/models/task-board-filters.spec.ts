import { ITask } from '@gauzy/contracts';
import { sprintBoardColumnsKey } from './sprint-board-columns';
import {
	boardColumnOf,
	boardColumns,
	initialFilters,
	personOptions,
	tasksOfPerson,
	taskSource
} from './task-board-filters';

const task = (...members: Array<{ id: string; firstName?: string; lastName?: string }>) =>
	({
		members: members.map(({ id, firstName, lastName }) => ({ id, user: { firstName, lastName } }))
	}) as unknown as ITask;

describe('[GARD] task board filters', () => {
	it('shows every sprint column on Sprint, and none of "Nie przypisane" on Moje zadania', () => {
		expect(boardColumns('sprint')).toEqual(['unassigned', 'assigned', 'in-progress', 'ai-review', 'completed']);
		expect(boardColumns('mine')).toEqual(['assigned', 'in-progress', 'ai-review', 'completed']);
	});

	it('files an open task of nobody with the open tasks on Moje zadania, and keeps every other column', () => {
		expect(boardColumnOf('unassigned', 'mine')).toBe('assigned');
		expect(boardColumnOf('unassigned', 'sprint')).toBe('unassigned');
		for (const column of ['assigned', 'in-progress', 'ai-review', 'completed'] as const) {
			expect(boardColumnOf(column, 'mine')).toBe(column);
			expect(boardColumnOf(column, 'sprint')).toBe(column);
		}
		// Every column a task can take on Moje zadania is one of its columns.
		for (const column of boardColumns('sprint'))
			expect(boardColumns('mine')).toContain(boardColumnOf(column, 'mine'));
	});

	it('reads a sprint, one person in every sprint, or nothing', () => {
		expect(taskSource('s1', false, null)).toEqual({ kind: 'sprint', sprintId: 's1' });
		expect(taskSource('s1', false, 'e1')).toEqual({ kind: 'sprint', sprintId: 's1' });
		expect(taskSource(null, false, 'e1')).toEqual({ kind: 'none', reason: 'no-sprint' });
		expect(taskSource('s1', true, 'e1')).toEqual({ kind: 'person', employeeId: 'e1' });
		expect(taskSource(null, true, 'e1')).toEqual({ kind: 'person', employeeId: 'e1' });
		expect(taskSource('s1', true, null)).toEqual({ kind: 'none', reason: 'pick-person' });
	});

	it('keeps the tasks of the person picked, shared ones included', () => {
		const tasks = [task({ id: 'a' }), task({ id: 'b' }), task({ id: 'a' }, { id: 'b' }), task()];
		expect(tasksOfPerson(tasks, 'a')).toEqual([tasks[0], tasks[2]]);
		expect(tasksOfPerson(tasks, null)).toEqual(tasks);
		expect(tasksOfPerson(tasks, 'zzz')).toEqual([]);
	});

	it('lists the reader first, then everyone by name, from the organization and from the tasks', () => {
		const tasks = [task({ id: 'z', firstName: 'Żaneta', lastName: 'Zet' }), task({ id: 'a' }, { id: 'me' })];
		const people = personOptions(
			[
				{ id: 'me', label: 'Biuro GARD' },
				{ id: 'a', label: 'Anna Woźnicka' },
				{ id: 'b', label: 'Bartosz Formela' }
			],
			tasks,
			'me',
			true
		);
		expect(people.map((person) => [person.id, person.name, person.count, person.me])).toEqual([
			['me', 'Biuro GARD', 1, true],
			['a', 'Anna Woźnicka', 1, false],
			['b', 'Bartosz Formela', 0, false],
			['z', 'Żaneta Zet', 1, false]
		]);
		// Not counted when the tasks read are one person's only.
		expect(personOptions([{ id: 'a', label: 'A' }], tasks, null, false).every((p) => p.count === null)).toBe(true);
		// The reader is offered even when no list names them.
		expect(personOptions([], [], 'me', true)).toEqual([{ id: 'me', name: '', count: 0, me: true }]);
	});

	it('opens Moje zadania on the reader in the current sprint, and Sprint on everyone', () => {
		expect(initialFilters('mine', {}, 'me')).toEqual({
			employeeId: 'me',
			allSprints: false,
			sprintId: null,
			projectIds: []
		});
		expect(initialFilters('sprint', {}, 'me')).toEqual({
			employeeId: null,
			allSprints: false,
			sprintId: null,
			projectIds: []
		});
		// A reader who is no employee sees everyone.
		expect(initialFilters('mine', {}, null).employeeId).toBeNull();
	});

	it('takes the person, the sprint and the projects from the address', () => {
		expect(initialFilters('mine', { person: 'all', sprint: 'all', project: 'p1' }, 'me')).toEqual({
			employeeId: null,
			allSprints: true,
			sprintId: null,
			projectIds: ['p1']
		});
		expect(initialFilters('sprint', { person: 'e2', sprint: 's9', project: ['p1', 'p2'] }, 'me')).toEqual({
			employeeId: 'e2',
			allSprints: false,
			sprintId: 's9',
			projectIds: ['p1', 'p2']
		});
		expect(initialFilters('sprint', { person: 'me' }, 'me').employeeId).toBe('me');
		// "Every sprint" is a filter of Moje zadania only: the Sprint board always shows one sprint.
		expect(initialFilters('sprint', { sprint: 'all' }, 'me').allSprints).toBe(false);
	});

	it('keeps the hidden columns of each board apart, Sprint under its former key', () => {
		const scope = { userId: 'u1', organizationId: 'o1' };
		expect(sprintBoardColumnsKey(scope)).toBe('gauzy_sprint_board_hidden_columns_u1_o1');
		expect(sprintBoardColumnsKey({ ...scope, board: 'sprint' })).toBe('gauzy_sprint_board_hidden_columns_u1_o1');
		expect(sprintBoardColumnsKey({ ...scope, board: 'mine' })).toBe('gauzy_sprint_board_hidden_columns_u1_o1_mine');
	});
});
