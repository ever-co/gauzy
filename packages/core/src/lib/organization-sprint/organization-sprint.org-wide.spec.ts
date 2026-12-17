import '../core/entities/internal';

import { OrganizationSprintStatusEnum } from '@gauzy/contracts';
import { CrudService } from '../core/crud/crud.service';
import { asTenantUser, createTenantFixture } from '../core/testing/tenant-isolation/tenant-isolation.fixtures';
import { OrganizationSprint, OrganizationSprintTaskHistory, Task, TimeLog } from '../core/entities/internal';
import { OrganizationSprintService } from './organization-sprint.service';

/**
 * [GARD] A sprint belongs to the organization: it holds tasks of any project, each task keeping its own project. No
 * sprint is saved inside a project, one sprint is active at a time in the whole organization (the next ones planned
 * ahead in their own days), and completing a sprint or
 * summing it up reaches its tasks by the sprint alone, whatever their projects.
 */
describe('[GARD] organization-wide sprints', () => {
	const fixture = createTenantFixture();
	const scope = { tenantId: fixture.tenantId, organizationId: fixture.organizationId };

	let restore: () => void;
	let repository: { find: jest.Mock; manager: { transaction: jest.Mock; getRepository: jest.Mock } };
	let sprintRepository: { find: jest.Mock; findOne: jest.Mock; create: jest.Mock; save: jest.Mock; update: jest.Mock };
	let taskRepository: { find: jest.Mock; update: jest.Mock };
	let historyRepository: { save: jest.Mock };
	let timeLogRepository: { find: jest.Mock };
	let create: jest.SpyInstance;
	let service: OrganizationSprintService;

	beforeEach(() => {
		({ restore } = asTenantUser(fixture));
		sprintRepository = {
			find: jest.fn().mockResolvedValue([]),
			findOne: jest.fn(async ({ where }) => ({ id: where.id })),
			create: jest.fn((entity) => entity),
			save: jest.fn(async (entity) => ({ id: 'sprint-new', ...entity })),
			update: jest.fn()
		};
		taskRepository = { find: jest.fn().mockResolvedValue([]), update: jest.fn() };
		historyRepository = { save: jest.fn() };
		timeLogRepository = { find: jest.fn().mockResolvedValue([]) };
		const manager = {
			transaction: jest.fn(),
			getRepository: jest.fn((entity) => {
				if (entity === OrganizationSprint) return sprintRepository;
				if (entity === Task) return taskRepository;
				if (entity === OrganizationSprintTaskHistory) return historyRepository;
				if (entity === TimeLog) return timeLogRepository;
				throw new Error('unexpected repository');
			})
		};
		manager.transaction.mockImplementation(async (work) => work(manager));
		repository = { find: jest.fn().mockResolvedValue([]), manager };
		create = jest
			.spyOn(CrudService.prototype, 'create')
			.mockImplementation(async (entity) => ({ id: 'sprint-new', ...(entity as object) }) as never);
		const stub = {};
		service = new OrganizationSprintService(
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			{ ...repository, metadata: { tableName: 'organization_sprint', hasColumnWithPropertyPath: () => false } } as any,
			...(Array.from({ length: 4 }, () => stub) as [never, never, never, never]),
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			{ publish: jest.fn() } as any,
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			{
				findOneByIdString: jest.fn().mockRejectedValue(new Error('not an employee')),
				findOneByWhereOptions: jest.fn().mockResolvedValue({ id: 'role-manager' })
			} as any,
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			{ findActiveEmployeesByEmployeeIds: jest.fn().mockResolvedValue([]) } as any,
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			stub as any,
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			{ logActivity: jest.fn() } as any
		);
	});

	afterEach(() => {
		restore();
		jest.restoreAllMocks();
	});

	describe('create', () => {
		const input = { name: 'Sprint 52', length: 5, status: OrganizationSprintStatusEnum.ACTIVE, ...scope };

		it('saves the first sprint of an organization without any project', async () => {
			const sprint = await service.create(input);

			expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Sprint 52', projectId: null }));
			expect(sprint).toMatchObject({ id: 'sprint-new', projectId: null });
		});

		it('does not keep a project a client still sends: no sprint belongs to one project', async () => {
			await service.create({ ...input, projectId: 'project-1', project: { id: 'project-1' } as never });

			const saved = create.mock.calls[0][0];
			expect(saved.projectId).toBeNull();
			expect(saved).not.toHaveProperty('project');
		});

		it('looks for the open sprint in the whole organization, not in a project', async () => {
			await service.create({ ...input, projectId: 'project-1' });

			expect(repository.find).toHaveBeenCalledWith({ where: scope });
		});

		it('is refused as a second active sprint while a sprint made in any project is running', async () => {
			repository.find.mockResolvedValue([
				{ id: 'sprint-51', name: 'Sprint 51 bis', projectId: 'project-other', status: 'active', isActive: true }
			]);

			await expect(service.create(input)).rejects.toThrow('The sprint "Sprint 51 bis" is running');
			expect(create).not.toHaveBeenCalled();
		});

		describe('planning the next sprint while one runs', () => {
			const running = {
				id: 'sprint-51',
				name: 'Sprint 51',
				status: 'active',
				isActive: true,
				startDate: new Date('2026-12-14T00:00:00Z'),
				endDate: new Date('2026-12-18T23:59:59Z')
			};
			const planned = {
				name: 'Sprint 52',
				status: OrganizationSprintStatusEnum.UPCOMING,
				startDate: new Date('2026-12-21T00:00:00Z'),
				endDate: new Date('2026-12-25T23:59:59Z'),
				...scope
			};

			beforeEach(() => repository.find.mockResolvedValue([running]));

			it('creates an upcoming sprint in the days after the running one', async () => {
				const sprint = await service.create(planned);

				expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Sprint 52', status: 'upcoming' }));
				expect(sprint).toMatchObject({ id: 'sprint-new' });
			});

			it('creates the one after that too, beside a sprint planned already', async () => {
				repository.find.mockResolvedValue([running, { id: 'sprint-52', ...planned }]);

				await service.create({
					...planned,
					name: 'Sprint 53',
					startDate: new Date('2026-12-28T00:00:00Z'),
					endDate: new Date('2027-01-01T23:59:59Z')
				});

				expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Sprint 53' }));
			});

			it('refuses a sprint whose days overlap an open sprint, naming it and its days', async () => {
				await expect(
					service.create({ ...planned, startDate: new Date('2026-12-18T00:00:00Z') })
				).rejects.toThrow('The sprint overlaps the sprint "Sprint 51" (2026-12-14 – 2026-12-18)');
				expect(create).not.toHaveBeenCalled();
			});

			it('refuses a sprint without dates beside an open one', async () => {
				await expect(
					service.create({ ...planned, startDate: undefined, endDate: undefined })
				).rejects.toThrow('need dates');
			});

			it('does not count a completed sprint, nor one switched off', async () => {
				repository.find.mockResolvedValue([
					{ ...running, status: 'completed' },
					{ ...running, id: 'sprint-50', status: 'upcoming', isActive: false }
				]);

				await service.create({ ...planned, startDate: running.startDate });

				expect(create).toHaveBeenCalled();
			});
		});
	});

	describe('update', () => {
		const stored = {
			id: 'sprint-52',
			name: 'Sprint 52',
			projectId: null,
			status: 'upcoming',
			isActive: true,
			startDate: new Date('2026-12-21T00:00:00Z'),
			endDate: new Date('2026-12-25T23:59:59Z')
		};
		const running = {
			id: 'sprint-51',
			name: 'Sprint 51',
			status: 'active',
			isActive: true,
			startDate: new Date('2026-12-14T00:00:00Z'),
			endDate: new Date('2026-12-18T23:59:59Z')
		};

		it('refuses moving a planned sprint onto the days of the running one', async () => {
			jest.spyOn(CrudService.prototype, 'findOneByIdString').mockResolvedValue(stored as never);
			repository.find.mockResolvedValue([running, stored]);

			await expect(
				service.update('sprint-52', { organizationId: fixture.organizationId, startDate: new Date('2026-12-17T00:00:00Z') })
			).rejects.toThrow('overlaps the sprint "Sprint 51"');
			expect(create).not.toHaveBeenCalled();
		});

		it('refuses making a planned sprint active while another one is', async () => {
			jest.spyOn(CrudService.prototype, 'findOneByIdString').mockResolvedValue(stored as never);
			repository.find.mockResolvedValue([running, stored]);

			await expect(
				service.update('sprint-52', { organizationId: fixture.organizationId, status: OrganizationSprintStatusEnum.ACTIVE })
			).rejects.toThrow('only one sprint is active at a time');
		});

		it('checks nothing when the update resends the same status and dates (a task moved in)', async () => {
			jest.spyOn(CrudService.prototype, 'findOneByIdString').mockResolvedValue(stored as never);

			await service.update('sprint-52', {
				organizationId: fixture.organizationId,
				status: OrganizationSprintStatusEnum.UPCOMING,
				startDate: new Date(stored.startDate),
				endDate: new Date(stored.endDate)
			});

			expect(repository.find).not.toHaveBeenCalled();
			expect(create).toHaveBeenCalled();
		});

		it('finds the sprint by the organization alone and does not move it into a project', async () => {
			const find = jest
				.spyOn(CrudService.prototype, 'findOneByIdString')
				.mockResolvedValue({ id: 'sprint-52', name: 'Sprint 52', projectId: null } as never);

			await service.update('sprint-52', { organizationId: fixture.organizationId, name: 'Sprint 52!', projectId: 'project-1' });

			expect(find.mock.calls[0][1].where).toEqual({ organizationId: fixture.organizationId, tenantId: fixture.tenantId });
			const saved = create.mock.calls[0][0];
			expect(saved).toMatchObject({ id: 'sprint-52', name: 'Sprint 52!' });
			expect(saved).not.toHaveProperty('projectId');
		});
	});

	describe('complete', () => {
		/** A sprint made before, inside a project, with unfinished tasks of three projects (and of none). */
		const closing = {
			id: 'sprint-51',
			name: 'Sprint 51 bis',
			projectId: 'project-urbanistyka-tasks',
			status: 'active',
			isActive: true,
			dayStart: 1,
			length: 5,
			startDate: new Date('2026-12-14T00:00:00Z'),
			endDate: new Date('2026-12-18T23:59:59Z')
		};
		const next = { name: 'Sprint 52', startDate: '2026-12-21T00:00:00.000Z', endDate: '2026-12-25T23:59:59.999Z' };

		beforeEach(() => {
			jest.spyOn(CrudService.prototype, 'findOneByIdString').mockResolvedValue(closing as never);
			sprintRepository.find.mockResolvedValue([closing]);
			taskRepository.find.mockResolvedValue([
				{ id: 'task-a', projectId: 'project-urbanisci', status: 'open' },
				{ id: 'task-b', projectId: 'project-urbanistyka-tasks', status: 'in-progress' },
				{ id: 'task-c', projectId: null, status: 'open' },
				{ id: 'task-done', projectId: 'project-geodezja', status: 'completed' }
			]);
		});

		it('starts the new sprint for the organization, without the project of the one it completes', async () => {
			const result = await service.complete('sprint-51', { ...scope, moveTo: 'next', next });

			expect(sprintRepository.save).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'Sprint 52', projectId: null, ...scope })
			);
			expect(result.createdNextSprint).toBe(true);
		});

		it('carries the unfinished tasks of every project, found by the sprint alone', async () => {
			const result = await service.complete('sprint-51', { ...scope, moveTo: 'next', next });

			expect(taskRepository.find.mock.calls[0][0].where).toEqual({ ...scope, organizationSprintId: 'sprint-51' });
			expect(result.movedTaskIds).toEqual(['task-a', 'task-b', 'task-c']);
			// Only the sprint changes on a task: its project stays its own.
			expect(taskRepository.update.mock.calls[0][1]).toEqual({ organizationSprintId: 'sprint-new' });
		});

		it('refuses a new next sprint overlapping a sprint planned already, looked for in the whole organization', async () => {
			sprintRepository.find.mockResolvedValue([
				closing,
				{
					id: 'sprint-x',
					name: 'Sprint X',
					projectId: 'project-geodezja',
					status: 'upcoming',
					isActive: true,
					startDate: new Date('2026-12-24T00:00:00Z'),
					endDate: new Date('2026-12-31T23:59:59Z')
				}
			]);

			await expect(service.complete('sprint-51', { ...scope, moveTo: 'next', next })).rejects.toThrow(
				'overlaps the sprint "Sprint X"'
			);
			expect(sprintRepository.find).toHaveBeenCalledWith({ where: scope });
		});

		it('without values for the next sprint, moves on to the next sprint of the organization', async () => {
			const upcoming = {
				id: 'sprint-52',
				name: 'Sprint 52',
				projectId: null,
				status: 'upcoming',
				isActive: true,
				startDate: new Date('2026-12-21T00:00:00Z')
			};
			sprintRepository.find.mockResolvedValue([closing, upcoming]);

			const result = await service.complete('sprint-51', { ...scope });

			expect(result.createdNextSprint).toBe(false);
			expect(taskRepository.update.mock.calls[0][1]).toEqual({ organizationSprintId: 'sprint-52' });
		});

		it('creates that next sprint without a project when the organization has none', async () => {
			await service.complete('sprint-51', { ...scope });

			expect(sprintRepository.save).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'Sprint 51 bis 2', projectId: null })
			);
		});

		it('moves the tasks to a named sprint of the organization, whatever project it was made in', async () => {
			await service.complete('sprint-51', { ...scope, moveTo: 'sprint-other' });

			expect(sprintRepository.findOne.mock.calls[0][0].where).toEqual({ id: 'sprint-other', ...scope });
			expect(taskRepository.update.mock.calls[0][1]).toEqual({ organizationSprintId: 'sprint-other' });
		});
	});

	describe('summary', () => {
		it('counts the tasks, estimates and hours of every project in the sprint', async () => {
			jest.spyOn(CrudService.prototype, 'findOneByIdString').mockResolvedValue({
				id: 'sprint-52',
				projectId: null,
				startDate: new Date('2026-12-21T00:00:00Z'),
				endDate: new Date('2026-12-25T23:59:59Z')
			} as never);
			taskRepository.find.mockResolvedValue([
				{ id: 'task-a', projectId: 'project-urbanisci', status: 'open', estimate: 3600 },
				{ id: 'task-b', projectId: 'project-geodezja', status: 'completed', estimate: 1800 },
				{ id: 'task-c', projectId: null, status: 'open', estimate: null }
			]);
			timeLogRepository.find.mockResolvedValue([
				{ startedAt: new Date('2026-12-21T08:00:00Z'), stoppedAt: new Date('2026-12-21T10:00:00Z') },
				{ startedAt: new Date('2026-12-22T08:00:00Z'), stoppedAt: new Date('2026-12-22T08:30:00Z') }
			]);

			const summary = await service.summary('sprint-52', fixture.organizationId);

			// No project in what selects the tasks or their time.
			expect(taskRepository.find.mock.calls[0][0].where).toEqual({ ...scope, organizationSprintId: 'sprint-52' });
			expect(Object.keys(timeLogRepository.find.mock.calls[0][0].where)).toEqual(['tenantId', 'organizationId', 'taskId']);
			expect(summary).toEqual({
				taskCount: 3,
				finishedCount: 1,
				unfinishedCount: 2,
				estimateSeconds: 5400,
				workedSeconds: 9000,
				// [GARD] The logs here carry no employee: nobody to split the time between.
				workedSecondsByEmployee: {}
			});
		});
	});
});
