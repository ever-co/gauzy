import '../entities/internal';
import { BadRequestException } from '@nestjs/common';
import { DataSource, Table } from 'typeorm';
import { BaseEntityEnum } from '@gauzy/contracts';
import { coreEntities } from '../entities';
import { RequestContext } from '../context/request-context';
import { Comment, Employee, OrganizationTeam, Task } from '../entities/internal';
import { MultiORMEnum } from '../utils';
import { CrudService } from './crud.service';

const TIMEOUT = 120_000;

const TENANT = '4d000000-0000-4000-8000-0000000000a1';
const EMPLOYEE = '4d000000-0000-4000-8000-0000000000b1';
const COLLEAGUE = '4d000000-0000-4000-8000-0000000000b2';
const COMMENT = '4d000000-0000-4000-8000-0000000000c1';
const REPLY = '4d000000-0000-4000-8000-0000000000c2';
const RECORD = '4d000000-0000-4000-8000-0000000000d1';
const TEXT = 'The offer is signed';
const REPLY_TEXT = 'Since when?';

type Conditions = Record<string, unknown>;

class Employees extends CrudService<Employee> {}
class Teams extends CrudService<OrganizationTeam> {}
class Tasks extends CrudService<Task> {}
class Comments extends CrudService<Comment> {}

const SERVICES = { Employee: Employees, OrganizationTeam: Teams, Task: Tasks, Comment: Comments };
const ENTITIES = { Employee, OrganizationTeam, Task, Comment };

type Holder = keyof typeof SERVICES;

/**
 * The comment routes answer a comment by the rules of the record it is on. A filter or a sort by its text, sent to the
 * list of another record, would tell what it says by the rows that come back.
 */
describe('conditions on the text of a comment', () => {
	let dataSource: DataSource;
	let request: { query?: unknown };

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: coreEntities,
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		// Only the tables these reads join exist, so the keys that point at the others are not checked
		await dataSource.query('PRAGMA foreign_keys = OFF');
		const assignees = dataSource
			.getMetadata(Employee)
			.manyToManyRelations.find(({ propertyName }) => propertyName === 'assignedComments').junctionEntityMetadata;
		const queryRunner = dataSource.createQueryRunner();
		for (const metadata of [dataSource.getMetadata(Employee), dataSource.getMetadata(Comment), assignees]) {
			await queryRunner.createTable(Table.create(metadata, dataSource.driver));
		}

		for (const id of [EMPLOYEE, COLLEAGUE]) {
			await dataSource.getRepository(Employee).insert({ id, tenantId: TENANT, userId: id });
		}
		const onRecord = { tenantId: TENANT, entity: BaseEntityEnum.Task, entityId: RECORD, resolved: false };
		await dataSource.getRepository(Comment).insert({ id: COMMENT, comment: TEXT, ...onRecord });
		await dataSource
			.getRepository(Comment)
			.insert({ id: REPLY, comment: REPLY_TEXT, parentId: COMMENT, ...onRecord });
		await dataSource.createQueryBuilder().relation(Employee, 'assignedComments').of(EMPLOYEE).add(COMMENT);
	}, TIMEOUT);

	afterAll(() => dataSource?.destroy());

	beforeEach(() => {
		request = {};
		jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({ _req: {} } as never);
		jest.spyOn(RequestContext, 'currentRequest').mockImplementation(() => request as never);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ tenantId: TENANT } as never);
		// Every permission there is: a comment follows the rules of its own record for an administrator too
		jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(true);
		jest.spyOn(RequestContext, 'hasAnyPermission').mockReturnValue(true);
	});

	afterEach(() => jest.restoreAllMocks());

	function serviceOf(holder: Holder, mikroOrmRepository: unknown = {}): CrudService<any> {
		const Service = SERVICES[holder] as new (...repositories: unknown[]) => CrudService<any>;
		return new Service(dataSource.getRepository(ENTITIES[holder]), mikroOrmRepository);
	}

	async function idsOf(holder: Holder, options: Conditions): Promise<string[]> {
		request = { query: options };
		const { items } = await serviceOf(holder).findAll(options as never);
		return items.map(({ id }) => id);
	}

	const TEXT_CONDITIONS: [string, Holder, Conditions][] = [
		['a filter on employees', 'Employee', { where: { assignedComments: { comment: TEXT } } }],
		['a sort of employees', 'Employee', { order: { assignedComments: { comment: 'ASC' } } }],
		['an alternative', 'Employee', { where: [{ id: EMPLOYEE }, { assignedComments: { comment: TEXT } }] }],
		['a joined key', 'Employee', { where: { 'assignedComments.comment': TEXT } }],
		['an operator', 'Employee', { where: { assignedComments: { comment: { $like: 'The offer%' } } } }],
		['a filter on teams', 'OrganizationTeam', { where: { assignedComments: { comment: TEXT } } }],
		['a filter on tasks', 'Task', { where: { members: { assignedComments: { comment: TEXT } } } }],
		['a filter on comments', 'Comment', { where: { members: { assignedComments: { comment: TEXT } } } }],
		[
			'the thread of such a comment',
			'Employee',
			{ where: { assignedComments: { replies: { comment: REPLY_TEXT } } } }
		]
	];

	it.each(TEXT_CONDITIONS)('refuses it to everyone, in %s', async (_label, holder, options) => {
		const read = idsOf(holder, options);

		await expect(read).rejects.toThrow(BadRequestException);
		await expect(read).rejects.toThrow(/comment routes/);
	});

	it.each(TEXT_CONDITIONS)(
		'refuses it under MikroORM too, before the read, in %s',
		async (_label, holder, options) => {
			const findAndCount = jest.fn();
			const underMikroOrm = serviceOf(holder, { findAndCount });
			Object.defineProperty(underMikroOrm, 'ormType', { value: MultiORMEnum.MikroORM });
			request = { query: options };

			await expect(underMikroOrm.findAll(options as never)).rejects.toThrow(/comment routes/);
			expect(findAndCount).not.toHaveBeenCalled();
		}
	);

	it.each<[string, Conditions]>([
		['id', { id: COMMENT }],
		['record', { entity: BaseEntityEnum.Task, entityId: RECORD }],
		['state', { resolved: false }]
	])('keeps the filter on the %s of a comment', async (_label, condition) => {
		await expect(idsOf('Employee', { where: { assignedComments: condition } })).resolves.toEqual([EMPLOYEE]);
	});

	it('keeps a select of the text', async () => {
		const options = { where: { id: EMPLOYEE }, select: { id: true, assignedComments: { comment: true } } };

		await expect(idsOf('Employee', options)).resolves.toEqual([EMPLOYEE]);
	});

	it('keeps the filter and the sort of the comments themselves', async () => {
		await expect(idsOf('Comment', { where: { comment: TEXT }, order: { comment: 'ASC' } })).resolves.toEqual([
			COMMENT
		]);
	});

	it('keeps the filter of the comments by the text of their thread', async () => {
		await expect(idsOf('Comment', { where: { parent: { comment: TEXT } } })).resolves.toEqual([REPLY]);
		await expect(idsOf('Comment', { where: { replies: { comment: REPLY_TEXT } } })).resolves.toEqual([COMMENT]);
	});

	it('keeps a condition the server builds', async () => {
		request = { query: { where: { tenantId: TENANT } } };

		const { items } = await serviceOf('Employee').findAll({
			where: { assignedComments: { comment: TEXT } }
		} as never);

		expect(items.map(({ id }) => id)).toEqual([EMPLOYEE]);
	});
});
