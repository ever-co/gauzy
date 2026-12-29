import { CallHandler, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { ModuleRef, Reflector } from '@nestjs/core';
import { lastValueFrom, of } from 'rxjs';
import { HIDDEN_PROJECT_ROWS, HiddenProjectsInterceptor } from './hidden-projects.interceptor';

/**
 * CORE-27 (ever-co/ever-gauzy#12031): the routes that answer time entries, reports, tasks and the timer status answer a
 * project the caller may not see as its id and `projectHidden`, the hidden projects being read once per request.
 */

const CONFIDENTIAL = 'project-client-x-redesign';

describe('HiddenProjectsInterceptor', () => {
	let hiddenProjects: jest.Mock;
	let metadata: Record<string, unknown>;
	let interceptor: HiddenProjectsInterceptor;
	const handler = (): void => undefined;
	class Controller {}
	let query: Record<string, unknown>;
	let request: { method?: string; body?: unknown };
	const context = {
		getType: () => 'http',
		getHandler: () => handler,
		getClass: () => Controller,
		switchToHttp: () => ({ getRequest: () => ({ query, ...request }) })
	} as unknown as ExecutionContext;
	const isProjectProperty = (name: string) => ['id', 'name', 'budget', 'members'].includes(name);
	const answering = (answer: unknown): CallHandler => ({ handle: () => of(answer) });

	beforeEach(() => {
		metadata = {};
		query = {};
		request = {};
		hiddenProjects = jest.fn().mockResolvedValue(new Map([[CONFIDENTIAL, 'Client X redesign']]));
		const moduleRef = {
			get: jest.fn().mockReturnValue({ hiddenProjects, isProjectProperty })
		} as unknown as ModuleRef;
		const reflector = {
			getAllAndOverride: jest.fn((key: string) => metadata[key])
		} as unknown as Reflector;
		interceptor = new HiddenProjectsInterceptor(moduleRef, reflector);
	});

	it('answers a hidden project of a daily report row as its id and the marker, the time staying', async () => {
		const report = [
			{
				date: '2026-11-09',
				logs: [{ project: { id: CONFIDENTIAL, name: 'Client X redesign' }, sum: 43200 }]
			}
		];

		const answer = await lastValueFrom(interceptor.intercept(context, answering(report)));

		expect(answer).toEqual([
			{ date: '2026-11-09', logs: [{ project: { id: CONFIDENTIAL, projectHidden: true }, sum: 43200 }] }
		]);
		expect(hiddenProjects).toHaveBeenCalledTimes(1);
	});

	it('withholds a project that nothing identifies only where the request chose the columns', async () => {
		const tasks = [{ id: 'task-1', project: { name: 'Client X redesign' } }];

		expect(await lastValueFrom(interceptor.intercept(context, answering(tasks)))).toBe(tasks);

		query = { relations: ['project'], select: { id: 'true', project: { name: 'true' } } };
		expect(await lastValueFrom(interceptor.intercept(context, answering(tasks)))).toEqual([
			{ id: 'task-1', project: { projectHidden: true } }
		]);
	});

	describe('a filter or a sort by what a project holds', () => {
		const next = { handle: jest.fn(() => of([])) };
		const run = () => lastValueFrom(interceptor.intercept(context, next));

		beforeEach(() => next.handle.mockClear());

		const CONTENT_CONDITIONS: [string, Record<string, unknown>][] = [
			['a filter', { where: { project: { name: 'Client X redesign' } } }],
			['a filter in one of several alternatives', { where: [{ title: 'a' }, { project: { name: 'Client X' } }] }],
			['a filter behind an operator', { where: { project: { $or: [{ budget: { $gt: '1000' } }] } } }],
			['a filter through another relation', { where: { teams: { projects: { name: 'Client X redesign' } } } }],
			['a filter on who is in it', { where: { project: { members: { employeeId: 'employee-1' } } } }],
			['a sort', { order: { project: { budget: 'desc' } } }],
			['a flat sort', { order: { 'project.budget': 'ASC' } }],
			['the legacy data parameter', { data: JSON.stringify({ findInput: { project: { name: 'Client X' } } }) }]
		];

		it.each(CONTENT_CONDITIONS)('refuses %s while a project is hidden, before the read', async (_label, stated) => {
			query = stated;

			await expect(run()).rejects.toThrow(ForbiddenException);
			expect(next.handle).not.toHaveBeenCalled();
		});

		it.each(CONTENT_CONDITIONS)('runs %s where nothing is hidden', async (_label, stated) => {
			hiddenProjects.mockResolvedValue(new Map());
			query = stated;

			await expect(run()).resolves.toEqual([]);
		});

		it('refuses the query string a count route takes as its filter', async () => {
			request = { method: 'GET' };
			query = { project: { name: 'Client X redesign' } };

			await expect(run()).rejects.toThrow(ForbiddenException);
		});

		it.each<[string, Record<string, unknown>, { method?: string; body?: unknown }]>([
			['a filter on the id of a project', { where: { project: { id: CONFIDENTIAL } } }, { method: 'GET' }],
			['a filter on the ids of projects', { where: { projects: { id: [CONFIDENTIAL] } } }, { method: 'GET' }],
			['a filter on the column of the record', { where: { projectId: CONFIDENTIAL } }, { method: 'GET' }],
			['a sort by the project itself', { order: { project: 'ASC' } }, { method: 'GET' }],
			['the relations of a project', { relations: ['project.members'] }, { method: 'GET' }],
			['the columns of a project', { select: { project: { name: 'true' } } }, { method: 'GET' }],
			['a record sent with its project', {}, { method: 'PUT', body: { title: 'a', project: { name: 'Own' } } }]
		])('runs %s while a project is hidden', async (_label, stated, sent) => {
			query = stated;
			request = sent;

			await expect(run()).resolves.toEqual([]);
		});
	});

	it('answers as the route did where nothing is hidden', async () => {
		hiddenProjects.mockResolvedValue(new Map());
		const report = [{ logs: [{ project: { id: CONFIDENTIAL, name: 'Client X redesign' } }] }];

		expect(await lastValueFrom(interceptor.intercept(context, answering(report)))).toBe(report);
	});

	it('answers an answer without anything to walk as it is', async () => {
		expect(await lastValueFrom(interceptor.intercept(context, answering(42)))).toBe(42);
		expect(await lastValueFrom(interceptor.intercept(context, answering(null)))).toBeNull();
	});

	it('reads the hidden projects before the route runs, so a failed read runs no write', async () => {
		hiddenProjects.mockRejectedValue(new Error('database unavailable'));
		const route = jest.fn(() => of({ id: 'log-1', isRunning: true }));

		await expect(lastValueFrom(interceptor.intercept(context, { handle: route }))).rejects.toThrow(
			'database unavailable'
		);
		expect(route).not.toHaveBeenCalled();
	});

	it('reads how the route names its projects from the route', async () => {
		metadata[HIDDEN_PROJECT_ROWS] = { rootRowsAreProjects: { keep: ['duration'] } };
		const statistics = [{ id: CONFIDENTIAL, name: 'Client X redesign', duration: 43200 }];

		expect(await lastValueFrom(interceptor.intercept(context, answering(statistics)))).toEqual([
			{ id: CONFIDENTIAL, projectHidden: true, duration: 43200 }
		]);
	});
});
