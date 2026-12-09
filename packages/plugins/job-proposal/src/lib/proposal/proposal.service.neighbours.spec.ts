import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import {
	Column,
	CreateDateColumn,
	DataSource,
	DeleteDateColumn,
	Entity,
	Logger,
	ManyToOne,
	PrimaryColumn,
	RelationId,
	Repository
} from 'typeorm';
import { CrudService, MultiORMEnum, RequestContext } from '@gauzy/core';
import { ProposalService } from './proposal.service';

/**
 * `ProposalService.findNeighbours`: the proposals just before and just after one proposal, in the
 * order the proposals list uses (`valueDate` DESC, `createdAt` DESC, `id` ASC).
 *
 * The queries run against a real in-memory better-sqlite3 database. The service is the real one,
 * on the real CRUD base, so the lookup of the open proposal is scoped exactly as in the app. The
 * table is a stand-in with the proposal's scope and sort columns, because the real entity pulls in
 * the whole entity graph. The expected neighbours come from sorting the seeded rows in JavaScript,
 * and that sort is checked against the database's own `ORDER BY` for the order the list sends.
 */

@Entity('neighbour_tenant')
class NeighbourTenant {
	@PrimaryColumn('varchar')
	id?: string;

	@DeleteDateColumn({ nullable: true })
	deletedAt?: Date;
}

@Entity('neighbour_employee')
class NeighbourEmployee {
	@PrimaryColumn('varchar')
	id?: string;

	@DeleteDateColumn({ nullable: true })
	deletedAt?: Date;
}

/** The proposal's scope and sort columns, declared the way `TenantOrganizationBaseEntity` and `Proposal` declare them. */
@Entity('neighbour_proposal')
class NeighbourProposal {
	@PrimaryColumn('varchar')
	id?: string;

	@CreateDateColumn()
	createdAt?: Date;

	@DeleteDateColumn({ nullable: true })
	deletedAt?: Date;

	@Column({ type: 'datetime', nullable: true })
	valueDate?: Date;

	@ManyToOne(() => NeighbourTenant, { nullable: true, onDelete: 'CASCADE' })
	tenant?: NeighbourTenant;

	@RelationId((row: NeighbourProposal) => row.tenant)
	@Column({ type: 'varchar', nullable: true })
	tenantId?: string;

	@Column({ type: 'varchar', nullable: true })
	organizationId?: string;

	@ManyToOne(() => NeighbourEmployee, { nullable: true, onDelete: 'CASCADE' })
	employee?: NeighbourEmployee;

	@RelationId((row: NeighbourProposal) => row.employee)
	@Column({ type: 'varchar', nullable: true })
	employeeId?: string;
}

const TENANT_A = '7e000000-0000-4000-8000-00000000000a';
const TENANT_B = '7e000000-0000-4000-8000-00000000000b';
const ORG_A = '7e000000-0000-4000-8000-0000000000a1';
const ORG_A2 = '7e000000-0000-4000-8000-0000000000a2';
const EMPLOYEE_1 = '7e000000-0000-4000-8000-0000000000e1';
const EMPLOYEE_2 = '7e000000-0000-4000-8000-0000000000e2';

/** A proposal id whose place among the others is set by `n` (ids are compared as text). */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

interface ISeedRow {
	id: string;
	valueDate: string | null;
	createdAt: string;
	employeeId: string;
	tenantId?: string;
	organizationId?: string;
	deletedAt?: string;
}

/**
 * Organization A of tenant A, plus rows that must never be neighbours. Dates are stored as text, as
 * TypeORM stores them on SQLite, and compared as text: `createdAt` can carry microseconds, as
 * PostgreSQL stores them.
 */
const SEED: ISeedRow[] = [
	{ id: id(10), valueDate: '2026-03-01 10:00:00.000', createdAt: '2026-03-01 09:00:00.000', employeeId: EMPLOYEE_1 },
	// Same valueDate and createdAt: the id decides (ASC), whatever the insert order.
	{ id: id(22), valueDate: '2026-02-01 10:00:00.000', createdAt: '2026-02-01 09:00:00.000', employeeId: EMPLOYEE_2 },
	{ id: id(21), valueDate: '2026-02-01 10:00:00.000', createdAt: '2026-02-01 09:00:00.000', employeeId: EMPLOYEE_1 },
	// Same valueDate, entered later: before the two above.
	{ id: id(23), valueDate: '2026-02-01 10:00:00.000', createdAt: '2026-02-02 09:00:00.000', employeeId: EMPLOYEE_2 },
	// Same valueDate and the same millisecond of createdAt: only the microseconds tell them apart.
	{
		id: id(31),
		valueDate: '2026-01-15 10:00:00.000',
		createdAt: '2026-01-15 09:00:00.123456',
		employeeId: EMPLOYEE_1
	},
	{
		id: id(32),
		valueDate: '2026-01-15 10:00:00.000',
		createdAt: '2026-01-15 09:00:00.123999',
		employeeId: EMPLOYEE_1
	},
	{ id: id(40), valueDate: '2026-01-01 10:00:00.000', createdAt: '2026-01-01 09:00:00.000', employeeId: EMPLOYEE_2 },
	// No valueDate: one group, at the top or the bottom depending on the database.
	{ id: id(51), valueDate: null, createdAt: '2026-04-01 09:00:00.000', employeeId: EMPLOYEE_1 },
	{ id: id(53), valueDate: null, createdAt: '2026-03-15 09:00:00.000', employeeId: EMPLOYEE_2 },
	{ id: id(52), valueDate: null, createdAt: '2026-03-15 09:00:00.000', employeeId: EMPLOYEE_1 },
	// Never neighbours: soft-deleted, another organization, another tenant.
	{
		id: id(60),
		valueDate: '2026-02-15 10:00:00.000',
		createdAt: '2026-02-15 09:00:00.000',
		employeeId: EMPLOYEE_1,
		deletedAt: '2026-02-16 09:00:00.000'
	},
	{
		id: id(70),
		valueDate: '2026-02-20 10:00:00.000',
		createdAt: '2026-02-20 09:00:00.000',
		employeeId: EMPLOYEE_1,
		organizationId: ORG_A2
	},
	{
		id: id(80),
		valueDate: '2026-02-25 10:00:00.000',
		createdAt: '2026-02-25 09:00:00.000',
		employeeId: EMPLOYEE_1,
		tenantId: TENANT_B
	}
];

/** The rows of the list the details page belongs to: tenant A, organization A, live. */
const LIST_ROWS = SEED.filter((row) => !row.deletedAt && !row.organizationId && !row.tenantId);

/**
 * The list's order, worked out in JavaScript: `valueDate` DESC with the undated rows first or
 * last, then `createdAt` DESC, then `id` ASC. The dates are compared as the stored text.
 */
function listOrder(rows: ISeedRow[], nullsFirst: boolean): string[] {
	const descending = (a: string, b: string) => (a === b ? 0 : a > b ? -1 : 1);
	return [...rows]
		.sort((a, b) => {
			if ((a.valueDate === null) !== (b.valueDate === null)) {
				return (a.valueDate === null) === nullsFirst ? -1 : 1;
			}
			return (
				descending(a.valueDate ?? '', b.valueDate ?? '') ||
				descending(a.createdAt, b.createdAt) ||
				(a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
			);
		})
		.map((row) => row.id);
}

/** The neighbours each row has in an ordered list of ids. */
function expectedNeighbours(order: string[], proposalId: string): { previous: string | null; next: string | null } {
	const index = order.indexOf(proposalId);
	return { previous: order[index - 1] ?? null, next: order[index + 1] ?? null };
}

/** Records every statement TypeORM sends. */
class StatementLog implements Logger {
	readonly statements: string[] = [];

	logQuery(query: string): void {
		this.statements.push(query);
	}
	logQueryError(): void {}
	logQuerySlow(): void {}
	logSchemaBuild(): void {}
	logMigration(): void {}
	log(): void {}
}

/** The service as PostgreSQL runs it: undated rows first under `valueDate DESC`. */
class PostgresOrderProposalService extends ProposalService {
	protected nullValueDatesFirst(): boolean {
		return true;
	}
}

/** The caller the request context answers with; each case may narrow it. */
const caller: {
	tenantId: string;
	organizationId: string | null;
	employeeId: string | null;
	mayChangeEmployee: boolean;
	tenantAdmin: boolean;
} = {
	tenantId: TENANT_A,
	organizationId: ORG_A,
	employeeId: null,
	mayChangeEmployee: true,
	tenantAdmin: true
};

function resetCaller(): void {
	caller.tenantId = TENANT_A;
	caller.organizationId = ORG_A;
	caller.employeeId = null;
	caller.mayChangeEmployee = true;
	caller.tenantAdmin = true;
}

function mockRequestContext(): void {
	jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
	jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({} as any);
	jest.spyOn(RequestContext, 'currentUser').mockImplementation(
		() =>
			({
				id: 'user-a',
				tenantId: caller.tenantId,
				employeeId: caller.employeeId,
				lastOrganizationId: caller.organizationId
			}) as any
	);
	jest.spyOn(RequestContext, 'currentTenantId').mockImplementation(() => caller.tenantId);
	jest.spyOn(RequestContext, 'currentOrganizationId').mockImplementation(() => caller.organizationId);
	// As the real one: the caller's employee, unless they may pick another one.
	jest.spyOn(RequestContext, 'currentEmployeeId').mockImplementation(() =>
		caller.mayChangeEmployee ? null : caller.employeeId
	);
	jest.spyOn(RequestContext, 'hasPermission').mockImplementation(() => caller.mayChangeEmployee);
	jest.spyOn(RequestContext, 'hasRoles').mockImplementation(() => caller.tenantAdmin);
}

describe('ProposalService.findNeighbours', () => {
	const log = new StatementLog();
	let dataSource: DataSource;
	let proposals: Repository<NeighbourProposal>;
	let service: ProposalService;

	/** The neighbours the service finds, as ids. */
	const neighbourIds = async (
		proposalId: string,
		employeeId?: string,
		on: ProposalService = service
	): Promise<{ previous: string | null; next: string | null }> => {
		const { previous, next } = await on.findNeighbours(proposalId, employeeId ? { employeeId } : {});
		return { previous: previous?.id ?? null, next: next?.id ?? null };
	};

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [NeighbourTenant, NeighbourEmployee, NeighbourProposal],
			synchronize: true,
			logger: log,
			logging: true
		});
		await dataSource.initialize();

		for (const tenant of [TENANT_A, TENANT_B]) {
			await dataSource.query('INSERT INTO neighbour_tenant (id) VALUES (?)', [tenant]);
		}
		for (const employee of [EMPLOYEE_1, EMPLOYEE_2]) {
			await dataSource.query('INSERT INTO neighbour_employee (id) VALUES (?)', [employee]);
		}
		for (const row of SEED) {
			await dataSource.query(
				'INSERT INTO neighbour_proposal (id, valueDate, createdAt, deletedAt, tenantId, organizationId, employeeId) VALUES (?, ?, ?, ?, ?, ?, ?)',
				[
					row.id,
					row.valueDate,
					row.createdAt,
					row.deletedAt ?? null,
					row.tenantId ?? TENANT_A,
					row.organizationId ?? ORG_A,
					row.employeeId
				]
			);
		}
		proposals = dataSource.getRepository(NeighbourProposal);
	});

	afterAll(async () => {
		await dataSource?.destroy();
	});

	beforeEach(() => {
		resetCaller();
		mockRequestContext();
		service = new ProposalService(proposals as any, {} as any);
	});

	afterEach(() => jest.restoreAllMocks());

	it('sorts the seed in JavaScript exactly as the database sorts the order the list sends', async () => {
		// SQLite sorts NULL lowest, so `valueDate DESC` puts the undated rows last (MySQL too).
		const rows = await proposals.find({
			where: { tenantId: TENANT_A, organizationId: ORG_A },
			order: { valueDate: 'DESC', createdAt: 'DESC', id: 'ASC' },
			select: { id: true }
		});
		expect(rows.map((row) => row.id)).toEqual(listOrder(LIST_ROWS, false));
	});

	it('finds, for every proposal, the rows either side of it in the list (undated rows last)', async () => {
		const order = listOrder(LIST_ROWS, false);
		expect(order.slice(-3)).toEqual([id(51), id(52), id(53)]);
		for (const proposalId of order) {
			expect({ proposalId, ...(await neighbourIds(proposalId)) }).toEqual({
				proposalId,
				...expectedNeighbours(order, proposalId)
			});
		}
	});

	it('finds, for every proposal, the rows either side of it in the list (undated rows first, as on PostgreSQL)', async () => {
		const postgres = new PostgresOrderProposalService(proposals as any, {} as any);
		const order = listOrder(LIST_ROWS, true);
		expect(order.slice(0, 3)).toEqual([id(51), id(52), id(53)]);
		for (const proposalId of order) {
			expect({ proposalId, ...(await neighbourIds(proposalId, undefined, postgres)) }).toEqual({
				proposalId,
				...expectedNeighbours(order, proposalId)
			});
		}
	});

	it('gives the first proposal no previous one and the last no next one', async () => {
		expect(await neighbourIds(id(10))).toEqual({ previous: null, next: id(23) });
		expect(await neighbourIds(id(53))).toEqual({ previous: id(52), next: null });

		const postgres = new PostgresOrderProposalService(proposals as any, {} as any);
		expect(await neighbourIds(id(51), undefined, postgres)).toEqual({ previous: null, next: id(52) });
		expect(await neighbourIds(id(40), undefined, postgres)).toEqual({ previous: id(31), next: null });
	});

	it('orders ties on both dates by id, whatever order the rows were entered in', async () => {
		// 22 was entered before 21, but 21 has the lower id.
		expect(await neighbourIds(id(21))).toEqual({ previous: id(23), next: id(22) });
		expect(await neighbourIds(id(22))).toEqual({ previous: id(21), next: id(32) });
		// The undated tie: 52 and 53 share their createdAt.
		expect(await neighbourIds(id(52))).toEqual({ previous: id(51), next: id(53) });
	});

	it('compares createdAt as stored, below the millisecond a JavaScript Date keeps', async () => {
		// 32 was entered 0.000543 s after 31, in the same millisecond: it comes first (createdAt DESC).
		expect(await neighbourIds(id(32))).toEqual({ previous: id(22), next: id(31) });
		expect(await neighbourIds(id(31))).toEqual({ previous: id(32), next: id(40) });
	});

	it('returns the neighbours with their dates', async () => {
		const { previous, next } = await service.findNeighbours(id(21));
		expect(previous).toEqual({ id: id(23), valueDate: expect.any(Date), createdAt: expect.any(Date) });
		expect(next).toEqual({ id: id(22), valueDate: expect.any(Date), createdAt: expect.any(Date) });

		const undated = await service.findNeighbours(id(53));
		expect(undated.previous).toEqual({ id: id(52), valueDate: null, createdAt: expect.any(Date) });
	});

	it('never returns a soft-deleted proposal, or one of another organization or tenant', async () => {
		// 60, 70 and 80 would sit between 10 and 23 by date.
		expect(await neighbourIds(id(10))).toEqual({ previous: null, next: id(23) });
		expect(await neighbourIds(id(23))).toEqual({ previous: id(10), next: id(21) });
	});

	it('looks only among the selected employee’s proposals when employeeId is given', async () => {
		const order = listOrder(
			LIST_ROWS.filter((row) => row.employeeId === EMPLOYEE_1),
			false
		);
		for (const proposalId of order) {
			expect({ proposalId, ...(await neighbourIds(proposalId, EMPLOYEE_1)) }).toEqual({
				proposalId,
				...expectedNeighbours(order, proposalId)
			});
		}
		expect(await neighbourIds(id(21), EMPLOYEE_1)).toEqual({ previous: id(10), next: id(32) });
	});

	it('gives no neighbours to a proposal that is not in the selected employee’s list', async () => {
		expect(await neighbourIds(id(23), EMPLOYEE_1)).toEqual({ previous: null, next: null });
	});

	it('holds a caller who cannot pick another employee to their own proposals', async () => {
		caller.mayChangeEmployee = false;
		caller.employeeId = EMPLOYEE_1;

		// The employee they ask for is ignored: the list is their own.
		expect(await neighbourIds(id(21), EMPLOYEE_2)).toEqual({ previous: id(10), next: id(32) });
		// Another employee's proposal is not found at all.
		await expect(service.findNeighbours(id(23))).rejects.toBeInstanceOf(NotFoundException);
	});

	it('does not find another tenant’s proposal', async () => {
		await expect(service.findNeighbours(id(80))).rejects.toBeInstanceOf(NotFoundException);

		caller.tenantId = TENANT_B;
		await expect(service.findNeighbours(id(10))).rejects.toBeInstanceOf(NotFoundException);
	});

	it('does not find a proposal outside the organization of a caller who is not a tenant admin', async () => {
		caller.tenantAdmin = false;
		caller.organizationId = ORG_A2;
		await expect(service.findNeighbours(id(10))).rejects.toBeInstanceOf(NotFoundException);

		caller.organizationId = ORG_A;
		expect(await neighbourIds(id(10))).toEqual({ previous: null, next: id(23) });
	});

	it('does not find a soft-deleted proposal', async () => {
		await expect(service.findNeighbours(id(60))).rejects.toBeInstanceOf(NotFoundException);
	});

	it('reads the open proposal, then sends one query per side', async () => {
		log.statements.length = 0;
		await service.findNeighbours(id(21));
		const selects = log.statements.filter((statement) => /^\s*SELECT/i.test(statement));
		expect(selects).toHaveLength(3);
		// Each side is a single row: no page of ids, no count.
		expect(selects.slice(1).every((statement) => /LIMIT 1\b/.test(statement))).toBe(true);
		expect(selects.some((statement) => /COUNT\(/i.test(statement))).toBe(false);
	});

	it('finds the neighbours when the scoped read runs on MikroORM and returns no scope columns', async () => {
		// Under DB_ORM=mikro-orm the read goes through MikroORM, where tenantId, organizationId and
		// employeeId mirror their relations (`persist: false`), so a field selection leaves them
		// unset. This stand-in answers the scoped read with the id alone, and only within the tenant
		// it was scoped to.
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.MikroORM);
		const tenantOf = (where: Record<string, any>): string | undefined => where['tenantId'] ?? where['tenant']?.id;
		const findOne = jest.fn(async (where: Record<string, any>) => {
			const row = SEED.find(
				(seed) => seed.id === where['id'] && (seed.tenantId ?? TENANT_A) === tenantOf(where) && !seed.deletedAt
			);
			return row ? { id: row.id, toJSON: () => ({ id: row.id }) } : null;
		});
		const mikroOrm = new ProposalService(proposals as any, { findOne } as any);

		expect(await neighbourIds(id(21), undefined, mikroOrm)).toEqual({ previous: id(23), next: id(22) });
		expect(await neighbourIds(id(21), EMPLOYEE_1, mikroOrm)).toEqual({ previous: id(10), next: id(32) });
		expect(await neighbourIds(id(23), EMPLOYEE_1, mikroOrm)).toEqual({ previous: null, next: null });
		expect(findOne).toHaveBeenCalledWith(expect.objectContaining({ id: id(21) }), expect.anything());
		expect(tenantOf(findOne.mock.calls[0][0])).toBe(TENANT_A);
		await expect(mikroOrm.findNeighbours(id(80))).rejects.toBeInstanceOf(NotFoundException);
	});
});
