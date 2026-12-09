import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { dropTables, insert, openTestDataSource, q, TEST_TARGETS, TestDialect } from '../fixtures/test-db';
import { EverConnectLicenceMembers } from './licence-members';
import { buildLicenceSummary } from './licence-summary';

/** `employee`, with the columns the count reads (Gauzy's real table has more). */
async function createEmployeeTable(dataSource: DataSource, d: TestDialect): Promise<void> {
	const t = (name: string) => q(d, name);
	const ts = d === 'postgres' ? 'timestamp' : d === 'mysql' ? 'datetime(6)' : 'datetime';
	const bool = d === 'postgres' ? 'boolean' : 'tinyint';
	await dataSource.query(
		`CREATE TABLE IF NOT EXISTS ${t('employee')} (${t('id')} varchar(64) PRIMARY KEY, ${t('tenantId')} varchar(64) NULL, ` +
			`${t('organizationId')} varchar(64) NULL, ${t('kind')} varchar(16) NULL DEFAULT 'human', ` +
			`${t('isActive')} ${bool} NULL, ${t('isArchived')} ${bool} NULL, ${t('deletedAt')} ${ts} NULL)`
	);
}

describe.each(TEST_TARGETS)('the members of the licence summary on $name', (target) => {
	const d = target.name;
	const TENANT = randomUUID();
	const OTHER = randomUUID();
	let dataSource: DataSource;
	let members: EverConnectLicenceMembers;

	const add = (values: Record<string, unknown>, tenantId = TENANT) =>
		insert(dataSource, d, 'employee', {
			id: randomUUID(),
			tenantId,
			organizationId: randomUUID(),
			isActive: true,
			isArchived: false,
			...values
		});

	const addMany = async (n: number, values: Record<string, unknown> = {}, tenantId = TENANT) => {
		for (let i = 0; i < n; i++) {
			await add(values, tenantId);
		}
	};

	beforeEach(async () => {
		dataSource = await openTestDataSource(target);
		await dropTables(dataSource, d, ['employee']);
		await createEmployeeTable(dataSource, d);
		members = new EverConnectLicenceMembers(dataSource);
	});

	afterEach(async () => {
		await dropTables(dataSource, d, ['employee']);
		await dataSource.destroy();
	});

	it('an empty tenant has no members', async () => {
		expect(await members.count(TENANT)).toEqual({ employees: 0, agents: 0 });
	});

	it('counts active people and active agents, each on its own', async () => {
		await addMany(3, { kind: 'human' });
		await addMany(2, { kind: 'agent' });
		expect(await members.count(TENANT)).toEqual({ employees: 3, agents: 2 });
	});

	it('a row without a kind is a person', async () => {
		await add({ kind: null });
		await add({ kind: 'human' });
		expect(await members.count(TENANT)).toEqual({ employees: 2, agents: 0 });
	});

	it('leaves out the inactive, the archived and the deleted, people and agents alike', async () => {
		await addMany(2, { kind: 'human' });
		await add({ kind: 'agent' });
		for (const kind of ['human', 'agent']) {
			await add({ kind, isActive: false });
			await add({ kind, isArchived: true });
			await add({ kind, deletedAt: '2026-11-30 10:00:00' });
		}
		expect(await members.count(TENANT)).toEqual({ employees: 2, agents: 1 });
	});

	it('unset flags count as active and not archived, as the columns default', async () => {
		await add({ kind: 'human', isActive: null, isArchived: null });
		await add({ kind: 'agent', isActive: null, isArchived: null });
		expect(await members.count(TENANT)).toEqual({ employees: 1, agents: 1 });
	});

	it('counts the members of every organization of the tenant, and of no other tenant', async () => {
		await addMany(4, { kind: 'human' });
		await addMany(7, { kind: 'human' }, OTHER);
		await addMany(5, { kind: 'agent' }, OTHER);
		expect(await members.count(TENANT)).toEqual({ employees: 4, agents: 0 });
		expect(await members.count(OTHER)).toEqual({ employees: 7, agents: 5 });
		expect(await members.count(randomUUID())).toEqual({ employees: 0, agents: 0 });
	});

	it('reads and never writes', async () => {
		await addMany(2, { kind: 'human' });
		const before = await dataSource.query(`SELECT COUNT(*) AS ${q(d, 'n')} FROM ${q(d, 'employee')}`);
		await members.count(TENANT);
		await members.count(TENANT);
		const after = await dataSource.query(`SELECT COUNT(*) AS ${q(d, 'n')} FROM ${q(d, 'employee')}`);
		expect(Number(after[0].n)).toBe(Number(before[0].n));
	});

	// Nothing is refused above the number a licence includes: the rows are there, the count says so, and
	// the summary only suggests.
	it('above 25 members without a licence: every one of them is there and counted', async () => {
		await addMany(24, { kind: 'human' });
		await addMany(3, { kind: 'agent' });
		await addMany(13, { kind: 'human' });
		const counted = await members.count(TENANT);
		expect(counted).toEqual({ employees: 37, agents: 3 });
		const summary = buildLicenceSummary({
			cloud: false,
			connectAvailable: false,
			product: 'gauzy',
			members: counted,
			connection: null
		});
		expect(summary.state).toBe('not_connected');
		expect(summary.members.used).toBe(40);
		expect(summary.notice).toEqual({ kind: 'no_licence', members: 40, covered: 25, extra: 15 });
	});
});
