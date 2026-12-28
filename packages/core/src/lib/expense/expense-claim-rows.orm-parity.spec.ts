import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ApiErrorCode } from '../core/errors/api-error-codes';

/**
 * An expense claim keeps its lines in the expense table from the moment they are drafted. Every read of expenses —
 * lists, counts, the report, its daily chart and its statistics, split expenses, employee statistics, GraphQL — counts
 * a line once it is approved and never before, and the expense routes change none of them; a direct expense, which
 * every expense stored before claims is, reads and changes as it always did.
 *
 * Each case runs the real service, command handlers, query handler, resolver and controller over the real entities on
 * both ORMs, against one better-sqlite3 file whose tables TypeORM created. Marie holds one row of each kind, each
 * amount a different power of two, so a total names the rows it is made of.
 */

const TIMEOUT = 15 * 60 * 1000;

type Row = Record<string, any>;
type Orm = 'typeorm' | 'mikro-orm';

const ORMS: Orm[] = ['typeorm', 'mikro-orm'];

const id = (suffix: string) => `9d4e1c00-0000-4000-8000-${suffix.padStart(12, '0')}`;

const TENANT = id('a1');
const OTHER_TENANT = id('a2');
const ORG = id('b1');
const OTHER_ORG = id('b2');
const USER = id('c1');
const MARIE = id('d1');
const PAUL = id('d2');
const CATEGORY = id('e1');
const VENDOR = id('e2');
const PROJECT = id('e3');
const CLAIM = id('f1');

/** Marie's own rows. Two are spending: the direct expense and the approved line, 1 + 2. */
const DIRECT = id('101');
const APPROVED = id('102');
const DRAFT = id('103');
const SUBMITTED = id('104');
const REJECTED = id('105');
const CANCELLED = id('106');
/** The organization's rows to split. Two are spending, 64 + 128. */
const SPLIT_DIRECT = id('201');
const SPLIT_APPROVED = id('202');
const SPLIT_DRAFT = id('203');
const SPLIT_REJECTED = id('204');
/** Another tenant's rows. */
const FOREIGN_DIRECT = id('301');
const FOREIGN_APPROVED = id('302');

const ROWS: Array<{ id: string; amount: number; approvalState?: string; split?: boolean }> = [
	{ id: DIRECT, amount: 1 },
	{ id: APPROVED, amount: 2, approvalState: 'APPROVED' },
	{ id: DRAFT, amount: 4, approvalState: 'DRAFT' },
	{ id: SUBMITTED, amount: 8, approvalState: 'SUBMITTED' },
	{ id: REJECTED, amount: 16, approvalState: 'REJECTED' },
	{ id: CANCELLED, amount: 32, approvalState: 'CANCELLED' },
	{ id: SPLIT_DIRECT, amount: 64, split: true },
	{ id: SPLIT_APPROVED, amount: 128, approvalState: 'APPROVED', split: true },
	{ id: SPLIT_DRAFT, amount: 256, approvalState: 'DRAFT', split: true },
	{ id: SPLIT_REJECTED, amount: 512, approvalState: 'REJECTED', split: true }
];

const OWN_SPENDING = [DIRECT, APPROVED];
const SPENDING = [...OWN_SPENDING, SPLIT_DIRECT, SPLIT_APPROVED];
const SPENDING_TOTAL = 1 + 2 + 64 + 128;
const NOT_SPENDING = [DRAFT, SUBMITTED, REJECTED, CANCELLED, SPLIT_DRAFT, SPLIT_REJECTED];

const CLAIM_COLUMNS = ['approvalState', 'source', 'expenseClaimId'];

/** Midday on the 15th of this month: the statistics cover the last twelve months, and no zone moves it to another. */
const NOW = new Date();
const VALUE_DATE = new Date(NOW.getFullYear(), NOW.getMonth(), 15, 12, 0, 0);
const MONTH = {
	startDate: new Date(NOW.getFullYear(), NOW.getMonth(), 1),
	endDate: new Date(NOW.getFullYear(), NOW.getMonth() + 1, 0, 23, 59, 59)
};

describe('the lines of an expense claim, on TypeORM and on MikroORM', () => {
	const file = path.join(os.tmpdir(), `gauzy-expense-claim-rows-${process.pid}-${Date.now()}.sqlite3`);

	let loaded: Row = {};
	let dataSource: any;
	let orm: any;

	const insert = async (table: string, row: Row): Promise<void> => {
		const columns: Row[] = await dataSource.query(`PRAGMA table_info("${table}")`);
		const values: Row = { ...row };
		// A placeholder in every other NOT NULL column without a default.
		for (const column of columns) {
			if (column.name in values || !column.notnull || column.dflt_value !== null || column.pk) continue;
			values[column.name] = /int|bool|numeric|decimal|real|float/i.test(column.type) ? 0 : 'x';
		}
		const keys = Object.keys(values);
		await dataSource.query(
			`INSERT INTO "${table}" (${keys.map((key) => `"${key}"`).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
			keys.map((key) => values[key])
		);
	};

	const stored = async (expenseId: string): Promise<Row | undefined> =>
		(await dataSource.query(`SELECT * FROM "expense" WHERE "id" = ?`, [expenseId]))[0];

	/** A date as the ORM named writes it on this database: TypeORM as text, MikroORM as a number. */
	const storedDate = (ormType: Orm, date: Date): unknown =>
		ormType === 'mikro-orm'
			? orm.em.getPlatform().processDateProperty(date)
			: date.toISOString().replace('T', ' ').replace('Z', '');

	/** Puts the rows of every case in place of whatever a case before left, dated as the ORM named writes a date. */
	const storeRows = async (ormType: Orm): Promise<void> => {
		await dataSource.query('DELETE FROM "expense"');
		const values = { currency: 'EUR', valueDate: storedDate(ormType, VALUE_DATE), projectId: PROJECT };
		for (const { split, approvalState, ...row } of ROWS) {
			await insert('expense', {
				...values,
				...row,
				tenantId: TENANT,
				organizationId: ORG,
				employeeId: split ? null : MARIE,
				categoryId: CATEGORY,
				vendorId: VENDOR,
				splitExpense: split ? 1 : 0,
				...(approvalState ? { approvalState, source: 'CLAIM', expenseClaimId: CLAIM } : {})
			});
		}
		const foreign = { ...values, tenantId: OTHER_TENANT, organizationId: OTHER_ORG, splitExpense: 0 };
		await insert('expense', { ...foreign, id: FOREIGN_DIRECT, amount: 1024 });
		await insert('expense', {
			...foreign,
			id: FOREIGN_APPROVED,
			amount: 2048,
			approvalState: 'APPROVED',
			source: 'CLAIM',
			expenseClaimId: CLAIM
		});
	};

	/**
	 * Dates every expense in the spelling the report compares with. The report states its range as text on SQLite, on
	 * both ORMs, and text is never within the numbers MikroORM stores there; a database with a date type has one
	 * spelling. The range is not what these cases are about, so they put every row inside it.
	 */
	const dateForTheReport = async (): Promise<void> => {
		await dataSource.query('UPDATE "expense" SET "valueDate" = ?', [storedDate('typeorm', VALUE_DATE)]);
	};

	/** The expense surfaces over the repositories of the ORM named, as the modules build them. */
	const surfaces = (ormType: Orm) => {
		const service = new loaded.ExpenseService(
			new loaded.TypeOrmExpenseRepository(dataSource.getRepository(loaded.Expense)),
			// A fork per call, so one case's identity map never answers for another's rows.
			new loaded.MikroOrmExpenseRepository(orm.em.fork(), loaded.Expense)
		);
		// The ORM is a module constant of the CRUD base, read when the registry loaded; the instance states its own so
		// one registry runs both halves over the same mapping.
		Object.defineProperty(service, 'ormType', { get: () => ormType });

		const marie = { id: MARIE, kind: 'human', organization: { id: ORG } };
		const employeeService = {
			findOneByOptions: jest.fn(async () => marie),
			findOneByIdString: jest.fn(async () => marie),
			findOneByWhereOptions: jest.fn(async () => marie),
			findAll: jest.fn(async () => ({ items: [marie, { id: PAUL }], total: 2 })),
			findWorkingEmployees: jest.fn(async () => ({ items: [marie, { id: PAUL }], total: 2 })),
			create: jest.fn()
		};
		const statistics = new loaded.EmployeeStatisticsService(
			{ findAllIncomes: async () => ({ items: [], total: 0 }) },
			service,
			{},
			employeeService,
			{}
		);
		const updates = new loaded.ExpenseUpdateHandler(service, employeeService, statistics);
		const deletions = new loaded.ExpenseDeleteHandler(service, employeeService, statistics);
		const splits = new loaded.FindSplitExpenseHandler(service, employeeService);
		const commandBus = {
			execute: async (command: unknown) =>
				(command instanceof loaded.ExpenseUpdateCommand ? updates : deletions).execute(command as never)
		};
		const queryBus = { execute: async (query: unknown) => splits.execute(query as never) };

		return {
			service,
			statistics,
			employeeService,
			controller: new loaded.ExpenseController(
				service,
				new loaded.ExpenseMapService(),
				employeeService,
				commandBus,
				queryBus,
				{}
			),
			resolver: new loaded.ExpenseResolver(service, employeeService, commandBus, queryBus, {})
		};
	};

	const ids = (rows: Row[]) => rows.map((row) => row.id).sort();
	const sum = (rows: Row[]) => rows.reduce((total, row) => total + Number(row.amount), 0);

	/** What the client receives: every REST answer goes through the interceptor's `instanceToPlain`. */
	const answered = async (answer: Promise<unknown>): Promise<any> => {
		const { firstValueFrom, of } = require('rxjs');
		const interceptor = new loaded.TransformInterceptor();
		const context = { getHandler: () => () => undefined, getClass: () => Object };
		const body = await answer;
		return JSON.parse(
			JSON.stringify(await firstValueFrom(interceptor.intercept(context, { handle: () => of(body) })))
		);
	};

	beforeAll(async () => {
		const previous = { DB_ORM: process.env.DB_ORM, DB_TYPE: process.env.DB_TYPE };
		process.env.DB_ORM = 'mikro-orm';
		process.env.DB_TYPE = 'better-sqlite3';

		try {
			await jest.isolateModulesAsync(async () => {
				// MikroORM keeps decorator metadata in a process-wide store; this load's decorators write the mapping
				// under test into an empty one.
				require('@mikro-orm/core').MetadataStorage.clear();

				// Must be first: loads the entity graph before a service pulls an entity.
				const { Expense } = require('../core/entities/internal');

				const { coreEntities } = require('../core/entities');
				const { DataSource } = require('typeorm');
				const { MikroORM, EntityCaseNamingStrategy } = require('@mikro-orm/core');
				const { BetterSqliteDriver } = require('@mikro-orm/better-sqlite');
				const { SoftDeleteHandler } = require('mikro-orm-soft-delete');
				const {
					MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
					TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
				} = require('@gauzy/config');

				loaded = {
					Expense,
					...require('../core/context/request-context'),
					...require('../core/interceptors/transform.interceptor'),
					...require('../export-import/export-redact.decorator'),
					...require('../employee-statistics/employee-statistics.service'),
					...require('./expense.service'),
					...require('./expense.controller'),
					...require('./expense.resolver'),
					...require('./expense.map.service'),
					...require('./repository/type-orm-expense.repository'),
					...require('./repository/mikro-orm-expense.repository'),
					...require('./commands'),
					...require('./commands/handlers/expense.update.handler'),
					...require('./commands/handlers/expense.delete.handler'),
					...require('./queries/handlers/expense.find-split-expense.handler')
				};

				// TypeORM creates the tables, as the migrations do in an installation; both ORMs then use them.
				dataSource = new DataSource({
					type: 'better-sqlite3',
					database: file,
					entities: coreEntities,
					synchronize: true,
					logging: false,
					invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
				});
				await dataSource.initialize();

				// The placeholder column of the custom fields, which the migrations add and `synchronize` does not.
				for (const table of ['employee', 'organization_project']) {
					await dataSource.query(`ALTER TABLE "${table}" ADD "fix_relational_custom_fields" boolean`);
				}

				orm = await MikroORM.init({
					driver: BetterSqliteDriver,
					dbName: file,
					entities: coreEntities,
					namingStrategy: EntityCaseNamingStrategy,
					extensions: [SoftDeleteHandler],
					autoJoinRefsForFilters: MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
					allowGlobalContext: true,
					discovery: { warnWhenNoEntities: false }
				});
			});
		} finally {
			for (const [key, value] of Object.entries(previous)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}

		await dataSource.query('PRAGMA foreign_keys = OFF');
		for (const [tenantId, organizationId] of [
			[TENANT, ORG],
			[OTHER_TENANT, OTHER_ORG]
		]) {
			await insert('tenant', { id: tenantId, name: 'tenant' });
			await insert('organization', { id: organizationId, name: 'organization', tenantId, currency: 'EUR' });
		}
		await insert('user', { id: USER, tenantId: TENANT });
		const scope = { tenantId: TENANT, organizationId: ORG };
		await insert('employee', { id: MARIE, userId: USER, ...scope });
		await insert('expense_category', { id: CATEGORY, name: 'Travel', ...scope });
		await insert('organization_vendor', { id: VENDOR, name: 'Rail', ...scope });
		await insert('organization_project', { id: PROJECT, name: 'Lyon office', ...scope });
	}, TIMEOUT);

	afterAll(async () => {
		await orm?.close(true);
		await dataSource?.destroy();
		try {
			fs.unlinkSync(file);
		} catch {
			// The file is the operating system's temporary directory's to reclaim.
		}
	});

	describe.each(ORMS)('on %s', (ormType) => {
		beforeEach(async () => {
			await storeRows(ormType);

			const user = { id: USER, tenantId: TENANT, lastOrganizationId: ORG, employeeId: MARIE };
			jest.spyOn(loaded.RequestContext, 'currentUser').mockReturnValue(user);
			jest.spyOn(loaded.RequestContext, 'currentUserId').mockReturnValue(USER);
			jest.spyOn(loaded.RequestContext, 'currentTenantId').mockReturnValue(TENANT);
			jest.spyOn(loaded.RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
			jest.spyOn(loaded.RequestContext, 'currentEmployeeId').mockReturnValue(MARIE);
			jest.spyOn(loaded.RequestContext, 'hasPermission').mockReturnValue(true);
		});

		afterEach(() => jest.restoreAllMocks());

		describe('reads count direct expenses and approved lines only', () => {
			it('stores every row, so what the reads leave out is there to be left out', async () => {
				const [{ n }] = await dataSource.query(`SELECT COUNT(*) AS "n" FROM "expense" WHERE "tenantId" = ?`, [
					TENANT
				]);
				expect(Number(n)).toBe(SPENDING.length + NOT_SPENDING.length);
			});

			it('lists, pages and counts them', async () => {
				const { service, controller } = surfaces(ormType);

				const listed = await controller.findAll({
					relations: ['category'],
					findInput: { organizationId: ORG }
				});
				expect([ids(listed.items), listed.total]).toEqual([SPENDING, SPENDING.length]);

				const month = await controller.findAll({
					findInput: { organizationId: ORG },
					filterDate: VALUE_DATE.toISOString()
				});
				expect([ids(month.items), month.total]).toEqual([SPENDING, SPENDING.length]);

				const everything = await controller.findAll({});
				expect(ids(everything.items)).toEqual(SPENDING);

				const page = await controller.pagination({ where: { organizationId: ORG }, take: 100 });
				expect([ids(page.items), page.total]).toEqual([SPENDING, SPENDING.length]);
				expect((await controller.pagination({ take: 100 })).total).toBe(SPENDING.length);

				expect(ids(await service.find())).toEqual(SPENDING);
				expect(await controller.getCount({ organizationId: ORG })).toBe(SPENDING.length);
				expect(await controller.getCount()).toBe(SPENDING.length);
				expect(await service.count({ where: { organizationId: ORG } })).toBe(SPENDING.length);
			});

			it('narrows the state a caller filters on, and never answers the drafts for it', async () => {
				const { controller } = surfaces(ormType);

				expect((await controller.findAll({ findInput: { approvalState: 'DRAFT' } })).items).toEqual([]);
				expect(await controller.getCount({ approvalState: 'DRAFT' })).toBe(0);
				expect(
					ids((await controller.pagination({ where: { approvalState: 'APPROVED' }, take: 100 })).items)
				).toEqual([APPROVED, SPLIT_APPROVED]);
				const alternatives = [{ approvalState: 'REJECTED' }, { id: DRAFT }, { id: DIRECT }];
				expect(ids((await controller.findAll({ findInput: alternatives })).items)).toEqual([DIRECT]);
			});

			it('answers them, and no other row, to a filter that is not made of conditions', async () => {
				const { controller } = surfaces(ormType);

				const answers: Row = {};
				for (const findInput of [[], {}, [{}], [5], [true], [[]], 5, true, DRAFT, FOREIGN_DIRECT, [DRAFT]]) {
					answers[JSON.stringify(findInput)] = await controller.findAll({ findInput }).then(
						(answer: Row) => ids(answer.items),
						() => 'refused'
					);
				}

				expect(answers).toEqual({
					'[]': SPENDING,
					'{}': SPENDING,
					'[{}]': SPENDING,
					'[5]': SPENDING,
					'[true]': SPENDING,
					'[[]]': SPENDING,
					'5': SPENDING,
					true: SPENDING,
					// Text is not conditions, and not the id of a row either.
					[JSON.stringify(DRAFT)]: 'refused',
					[JSON.stringify(FOREIGN_DIRECT)]: 'refused',
					[JSON.stringify([DRAFT])]: 'refused'
				});
			});

			it('reports, charts and totals them', async () => {
				await dateForTheReport();
				const { service, controller } = surfaces(ormType);
				const request = {
					organizationId: ORG,
					startDate: MONTH.startDate.toISOString(),
					endDate: MONTH.endDate.toISOString()
				};

				expect(ids(await service.getExpense(request))).toEqual(SPENDING);

				const grouped = await controller.getExpenseReport({ ...request, groupBy: 'project' });
				const reported = JSON.stringify(grouped);
				expect(SPENDING.filter((expenseId) => !reported.includes(expenseId))).toEqual([]);
				expect(NOT_SPENDING.filter((expenseId) => reported.includes(expenseId))).toEqual([]);

				const chart: Row[] = await controller.getDailyReportChartData(request);
				expect(chart.reduce((total, day) => total + Number(day.value.expense), 0)).toBe(SPENDING_TOTAL);

				const statistics = await controller.getStatistics(request);
				expect(statistics.count).toBe(SPENDING.length);
				expect(statistics.totals).toEqual([
					{ currency: 'EUR', count: SPENDING.length, amount: String(SPENDING_TOTAL) }
				]);
				expect(statistics.byEmployee.find((total: Row) => total.id === MARIE)).toMatchObject({
					count: 2,
					amount: '3'
				});
			});

			it('splits them', async () => {
				const { controller, resolver } = surfaces(ormType);

				for (const split of [
					await controller.findAllSplitExpenses({ relations: ['category'] }, MARIE),
					await controller.findMyExpenseWithSplitIncluded({ filterDate: VALUE_DATE.toISOString() })
				]) {
					expect(ids(split.items)).toEqual(SPENDING);
					expect(split.total).toBe(SPENDING.length);
					// Marie's own in full, and half of each expense the two employees share.
					expect(sum(split.items)).toBe(1 + 2 + 32 + 64);
				}

				const overGraphQl = await resolver.splitExpensesByEmployee(MARIE);
				expect(JSON.stringify(overGraphQl)).toContain(APPROVED);
				expect(NOT_SPENDING.filter((expenseId) => JSON.stringify(overGraphQl).includes(expenseId))).toEqual([]);
			});

			it('counts them in the statistics of the employee', async () => {
				const { statistics } = surfaces(ormType);

				const year = await statistics.getStatisticsByEmployeeId(MARIE);
				expect(year.expenseStatistics.filter(Number)).toEqual([1 + 2]);

				const own = await statistics.employeeExpenseInNMonths([MARIE], MONTH, ORG);
				expect(own.total).toBe(2);
				expect(sum(own.items)).toBe(1 + 2);

				const split = await statistics.employeeSplitExpenseInNMonths(MARIE, MONTH, ORG);
				expect([...split.values()].map((month: Row) => [month.expense.length, month.splitExpense])).toEqual([
					[2, (64 + 128) / 2]
				]);
			});

			it('answers them over GraphQL', async () => {
				const { resolver } = surfaces(ormType);

				const connection = await resolver.expenses(undefined, undefined, undefined, 50);
				expect(connection.edges.map((edge: Row) => edge.node.id).sort()).toEqual(SPENDING);
				expect(await resolver.expenseCount()).toBe(SPENDING.length);
				expect((await resolver.expense(APPROVED)).id).toBe(APPROVED);
				expect(await resolver.expense(DRAFT)).toBeNull();

				await dateForTheReport();
				expect((await resolver.expenseStatistics(MONTH.startDate, MONTH.endDate)).count).toBe(SPENDING.length);
			});

			it('answers one by its id, and a line that is not approved as a row that does not exist', async () => {
				const { service, controller } = surfaces(ormType);

				for (const expenseId of SPENDING) {
					expect((await controller.findById(expenseId)).id).toBe(expenseId);
				}
				for (const expenseId of NOT_SPENDING) {
					await expect(controller.findById(expenseId)).rejects.toMatchObject({ status: 404 });
				}
				expect((await service.findOneByOptions({ where: { id: APPROVED } })).id).toBe(APPROVED);
				expect((await service.findOneByWhereOptions({ id: APPROVED })).id).toBe(APPROVED);
				await expect(service.findOneByOptions({ where: { id: DRAFT } })).rejects.toMatchObject({ status: 404 });
				await expect(service.findOneByWhereOptions({ id: DRAFT })).rejects.toMatchObject({ status: 404 });
				for (const found of [
					await service.findOneOrFailByIdString(DRAFT),
					await service.findOneOrFailByOptions({ where: { id: DRAFT } }),
					await service.findOneOrFailByWhereOptions({ id: DRAFT })
				]) {
					expect(found.success).toBe(false);
				}
				expect((await service.findOneOrFailByIdString(APPROVED)).record.id).toBe(APPROVED);
				expect((await service.findOneOrFailByOptions({ where: { id: APPROVED } })).success).toBe(true);
				expect((await service.findOneOrFailByWhereOptions({ id: APPROVED })).success).toBe(true);
			});
		});

		describe('the expense routes change no row a claim owns', () => {
			const change = { amount: 999, currency: 'EUR', organizationId: ORG };

			/** Every change the routes and the GraphQL fields offer, by name. */
			const changes = (): Array<[string, (expenseId: string) => Promise<unknown>]> => {
				const { controller, resolver } = surfaces(ormType);
				return [
					['PUT /expense/:id', (expenseId) => controller.update(expenseId, change)],
					['DELETE /expense/:id', (expenseId) => controller.delete(expenseId, { employeeId: MARIE })],
					['DELETE /expense/:id/soft', (expenseId) => controller.softRemove(expenseId)],
					['PUT /expense/:id/recover', (expenseId) => controller.softRecover(expenseId)],
					['deleteExpense', (expenseId) => resolver.deleteExpense(expenseId)],
					['softDeleteExpense', (expenseId) => resolver.softDeleteExpense(expenseId)],
					['recoverExpense', (expenseId) => resolver.recoverExpense(expenseId)]
				];
			};

			it('answers 409 EXPENSE_CLAIM_OWNED whatever the state of the line, and leaves it as it was', async () => {
				for (const expenseId of [APPROVED, SPLIT_APPROVED, DRAFT, SUBMITTED, REJECTED, CANCELLED]) {
					const before = await stored(expenseId);

					for (const [name, run] of changes()) {
						const refusal: any = await run(expenseId).then(
							() => 'changed',
							(error) => error
						);
						expect([name, refusal.status, refusal.code]).toEqual([
							name,
							409,
							ApiErrorCode.EXPENSE_CLAIM_OWNED
						]);
					}
					expect(await stored(expenseId)).toEqual(before);
				}
			});

			it('takes either mark as enough: a row that only names a claim, or only states an approval', async () => {
				await dataSource.query(`UPDATE "expense" SET "approvalState" = NULL WHERE "id" = ?`, [APPROVED]);
				await dataSource.query(`UPDATE "expense" SET "expenseClaimId" = NULL WHERE "id" = ?`, [DRAFT]);

				for (const expenseId of [APPROVED, DRAFT]) {
					for (const [name, run] of changes()) {
						await expect(run(expenseId).then(() => `${name} went through`)).rejects.toMatchObject({
							status: 409
						});
					}
				}
			});

			it('does not restore a line its claim removed', async () => {
				await dataSource.query(`UPDATE "expense" SET "deletedAt" = ? WHERE "id" = ?`, [
					storedDate(ormType, VALUE_DATE),
					APPROVED
				]);

				for (const [, run] of changes()) {
					await expect(run(APPROVED)).rejects.toMatchObject({ status: 409 });
				}
				expect((await stored(APPROVED))?.deletedAt).not.toBeNull();
			});

			it('tells a caller nothing about a line of another tenant: it is a row that is not theirs, as before', async () => {
				for (const expenseId of [FOREIGN_APPROVED, FOREIGN_DIRECT]) {
					const before = await stored(expenseId);
					const { controller } = surfaces(ormType);

					await expect(controller.update(expenseId, change)).rejects.toMatchObject({ status: 400 });
					await expect(controller.softRemove(expenseId)).rejects.toMatchObject({ status: 404 });
					await expect(controller.softRecover(expenseId)).rejects.toMatchObject({ status: 404 });
					await controller.delete(expenseId, {}).catch((error: any) => expect(error.status).toBe(403));
					expect(await stored(expenseId)).toEqual(before);
				}
			});

			it('answers an owner it cannot read as each change answers its own failures, and changes nothing', async () => {
				const before = await stored(DIRECT);
				// An id that is no uuid is such a failure on PostgreSQL; SQLite reads any text as an id.
				jest.spyOn(Object.getPrototypeOf(loaded.ExpenseService.prototype), 'count').mockRejectedValue(
					new Error('invalid input syntax for type uuid')
				);

				const statuses: Row = {};
				for (const [name, run] of changes()) {
					statuses[name] = await run(DIRECT).then(
						() => 'changed',
						(error) => error.status
					);
				}

				expect(statuses).toEqual({
					'PUT /expense/:id': 400,
					'DELETE /expense/:id': 403,
					'DELETE /expense/:id/soft': 404,
					'PUT /expense/:id/recover': 404,
					deleteExpense: 403,
					softDeleteExpense: 404,
					recoverExpense: 404
				});
				expect(await stored(DIRECT)).toEqual(before);
			});

			it('updates, soft-deletes, restores and deletes a direct expense as before', async () => {
				const { controller, employeeService } = surfaces(ormType);

				await controller.update(DIRECT, change);
				expect(Number((await stored(DIRECT))?.amount)).toBe(999);
				// The average is over the direct expense as changed and the approved line, not the drafts.
				expect(employeeService.create).toHaveBeenLastCalledWith({ id: MARIE, averageExpenses: 999 + 2 });

				await controller.softRemove(DIRECT);
				expect((await stored(DIRECT))?.deletedAt).not.toBeNull();
				await expect(controller.findById(DIRECT)).rejects.toMatchObject({ status: 404 });

				await surfaces(ormType).controller.softRecover(DIRECT);
				expect((await stored(DIRECT))?.deletedAt).toBeNull();

				await controller.delete(DIRECT, { employeeId: MARIE });
				expect(await stored(DIRECT)).toBeUndefined();
			});
		});

		describe('what an expense answer holds', () => {
			it('leaves the three columns out of every REST answer', async () => {
				await dateForTheReport();
				const { controller } = surfaces(ormType);
				const request = {
					organizationId: ORG,
					startDate: MONTH.startDate.toISOString(),
					endDate: MONTH.endDate.toISOString()
				};
				const answers = [
					await answered(controller.findAll({ findInput: { organizationId: ORG } })),
					await answered(controller.pagination({ take: 100 })),
					await answered(controller.findById(APPROVED)),
					await answered(controller.findAllSplitExpenses({}, MARIE)),
					await answered(controller.getExpenseReport({ ...request, groupBy: 'date' })),
					await answered(controller.update(DIRECT, { amount: 5, currency: 'EUR', organizationId: ORG }))
				];

				for (const answer of answers) {
					const text = JSON.stringify(answer);
					// Control: each answer does hold an expense.
					expect(text).toContain('"amount"');
					expect(CLAIM_COLUMNS.filter((column) => text.includes(`"${column}"`))).toEqual([]);
				}
			});
		});
	});

	it('keeps the columns in the tenant export, which copies every row whatever its state', async () => {
		await storeRows('typeorm');
		const repository = dataSource.getRepository(loaded.Expense);
		const columns = repository.metadata.columns.map((column: Row) => column.propertyName);

		const exported = (await repository.find({ where: { tenantId: TENANT } })).map((row: Row) =>
			loaded.redactForExport(loaded.Expense, row, columns)
		);

		expect(ids(exported)).toEqual(ROWS.map((row) => row.id).sort());
		const draft = exported.find((row: Row) => row.id === DRAFT);
		expect([draft.approvalState, draft.source, draft.expenseClaimId]).toEqual(['DRAFT', 'CLAIM', CLAIM]);
	});
});
