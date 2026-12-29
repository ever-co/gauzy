// cspell:ignore roject
import { ExecutionContext } from '@nestjs/common';
import { requestNamesRelation } from './request-relations.helper';

/** Whether `project` is read below `tasks`. */
const isProjectOfTasks = (path: readonly string[]) =>
	path.includes('tasks') && path.lastIndexOf('project') > path.indexOf('tasks');

function names(request: { query?: unknown; body?: unknown }, type = 'http'): boolean {
	const context = { getType: () => type, switchToHttp: () => ({ getRequest: () => request }) };
	return requestNamesRelation(context as unknown as ExecutionContext, isProjectOfTasks);
}

describe('requestNamesRelation', () => {
	it.each([
		['a dotted path', { relations: ['tags', 'tasks.project'] }],
		['a comma-separated text', { relations: 'tags, tasks.project' }],
		['a nested object', { relations: { tasks: { project: 'true' } } }],
		['a nested object that asks for more below it', { relations: { tasks: { project: { members: 'true' } } } }],
		['a path split between a key and a text', { relations: { employee: 'tasks.project' } }],
		['a JSON parameter', { data: JSON.stringify({ relations: ['employee.tasks.project'] }) }],
		['a JSON parameter with an escaped letter', { data: '{"relations":["tasks.\\u0070roject"]}' }]
	])('sees the relation in %s', (_form, query) => {
		expect(names({ query })).toBe(true);
	});

	it('sees the relation in a body', () => {
		expect(names({ query: {}, body: { relations: ['tasks.project'] } })).toBe(true);
	});

	it('counts a request nested deeper than it looks as naming the relation', () => {
		const deep = Array.from({ length: 70 }, () => 'employee').join('.');

		expect(names({ query: { relations: { [deep]: 'true' } } })).toBe(true);
	});

	it.each([
		['neither name', { relations: ['members.employee'] }],
		['the names side by side', { relations: ['tasks', 'project'] }],
		['the names the other way round', { relations: ['project.tasks'] }],
		['a longer name', { where: { tasks: { projectId: 'project-1' } } }],
		['text that only looks like JSON', { search: '{tasks' }]
	])('leaves a request with %s alone', (_form, query) => {
		expect(names({ query, body: Buffer.from('tasks.project') })).toBe(false);
	});

	it('looks at HTTP requests only', () => {
		expect(names({ query: { relations: ['tasks.project'] } }, 'graphql')).toBe(false);
	});
});
