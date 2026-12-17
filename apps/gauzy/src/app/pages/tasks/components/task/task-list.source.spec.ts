import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { of } from 'rxjs';
import { TaskListSource, TASK_LIST_SORT_FIELDS, toTaskListOrder } from './task-list.source';

/** [GARD] The task list sorts by fields the API's `order` knows (Moje zadania, Zadania zespołu, Zadania). */
describe('TaskListSource sort', () => {
	describe('toTaskListOrder', () => {
		it('sorts a relation column by a field of the relation', () => {
			expect(toTaskListOrder([{ field: 'project', direction: 'asc' }])).toEqual({ project: { name: 'ASC' } });
			expect(toTaskListOrder([{ field: 'createdByUser', direction: 'desc' }])).toEqual({
				createdByUser: { firstName: 'DESC' }
			});
			expect(toTaskListOrder([{ field: 'parent', direction: 'asc' }])).toEqual({ parent: { number: 'ASC' } });
		});

		it('sorts the task number column by the task field `number`', () => {
			expect(toTaskListOrder([{ field: 'taskNumber', direction: 'desc' }])).toEqual({ number: 'DESC' });
		});

		it('keeps a column that is a task field as it is', () => {
			expect(
				toTaskListOrder([
					{ field: 'title', direction: 'asc' },
					{ field: 'dueDate', direction: 'desc' },
					{ field: 'status', direction: 'asc' },
					{ field: 'createdAt', direction: 'desc' }
				])
			).toEqual({ title: 'ASC', dueDate: 'DESC', status: 'ASC', createdAt: 'DESC' });
		});

		it('leaves out the columns built in the browser', () => {
			expect(
				toTaskListOrder([
					{ field: 'assignTo', direction: 'asc' },
					{ field: 'employeesMergedTeams', direction: 'desc' }
				])
			).toEqual({});
		});

		it('leaves out a sort without a direction', () => {
			expect(toTaskListOrder([{ field: 'project', direction: null }])).toEqual({});
			expect(toTaskListOrder()).toEqual({});
		});

		it('keeps several sorts, as the table sends them (the one in the bug report)', () => {
			expect(
				toTaskListOrder([
					{ field: 'dueDate', direction: 'asc' },
					{ field: 'project', direction: 'asc' }
				])
			).toEqual({ dueDate: 'ASC', project: { name: 'ASC' } });
		});

		it('maps every listed relation to a field path, never to the bare relation', () => {
			for (const [column, path] of Object.entries(TASK_LIST_SORT_FIELDS)) {
				expect(path === null || path !== column).toBe(true);
			}
		});
	});

	describe('the request', () => {
		const read = async (sort: { field: string; direction: 'asc' | 'desc' }[]): Promise<HttpParams> => {
			const get = jest.fn().mockReturnValue(of({ headers: new HttpHeaders(), body: { items: [], total: 0 } }));
			const source = new TaskListSource({ get } as unknown as HttpClient, { endPoint: '/api/tasks/me' });
			source.setSort(sort, false);
			await source.getElements();
			return get.mock.calls[0][1].params as HttpParams;
		};

		it('sends `order[project][name]`, not `order[project]`', async () => {
			const params = await read([
				{ field: 'dueDate', direction: 'asc' },
				{ field: 'project', direction: 'asc' }
			]);
			expect(params.get('order[dueDate]')).toBe('ASC');
			expect(params.get('order[project][name]')).toBe('ASC');
			expect(params.has('order[project]')).toBe(false);
		});

		it('sends no order for a column the server cannot sort', async () => {
			const params = await read([{ field: 'assignTo', direction: 'desc' }]);
			expect(params.keys().filter((key) => key.startsWith('order'))).toEqual([]);
		});
	});
});
