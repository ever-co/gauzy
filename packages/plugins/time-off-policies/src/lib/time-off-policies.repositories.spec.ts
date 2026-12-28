/**
 * The plugin's module started by Nest beside both ORMs, as the API starts it: every repository it provides is built
 * with the connection it needs, and what one ORM writes to a migrated table the other reads.
 */
const previousOrm = process.env['DB_ORM'];
process.env['DB_ORM'] = 'mikro-orm';

// The core barrel boots the whole application graph; the plugin needs its decorators, helpers and three entities.
jest.mock('@gauzy/core', () => jest.requireActual('./testing/core-stand-in').CORE_STAND_IN);

import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { EntityCaseNamingStrategy } from '@mikro-orm/core';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
	ActorTypeEnum,
	LedgerEntryKindEnum,
	TimeOffAccrualLineSourceEnum,
	TimeOffAccrualLineStatusEnum,
	TimeOffAssignmentSourceEnum
} from '@gauzy/contracts';
import { MikroOrmTimeOffAccrualLineRepository } from './accrual/repository/mikro-orm-time-off-accrual-line.repository';
import { TypeOrmTimeOffAccrualLineRepository } from './accrual/repository/type-orm-time-off-accrual-line.repository';
import { MikroOrmTimeOffAssignmentRuleRepository } from './assignments/repository/mikro-orm-time-off-assignment-rule.repository';
import { MikroOrmTimeOffPolicyAssignmentRepository } from './assignments/repository/mikro-orm-time-off-policy-assignment.repository';
import { TypeOrmTimeOffAssignmentRuleRepository } from './assignments/repository/type-orm-time-off-assignment-rule.repository';
import { TypeOrmTimeOffPolicyAssignmentRepository } from './assignments/repository/type-orm-time-off-policy-assignment.repository';
import { openAssignmentKey } from './assignments/time-off-policy-assignment.entity';
import { CreateTimeOffLedgerAndAccrualTables1791000097100 } from './database/migrations';
import { MikroOrmTimeOffLedgerEntryRepository } from './ledger/repository/mikro-orm-time-off-ledger-entry.repository';
import { TypeOrmTimeOffLedgerEntryRepository } from './ledger/repository/type-orm-time-off-ledger-entry.repository';
import { CORE_ENTITIES } from './testing/core-stand-in';
import { TIME_OFF_POLICIES_ENTITIES } from './time-off-policies-entities';
import { TIME_OFF_POLICIES_REPOSITORIES } from './time-off-policies-repositories';
import { TimeOffPoliciesModule } from './time-off-policies.module';

const ENTITIES = [...(CORE_ENTITIES as Array<new () => object>), ...TIME_OFF_POLICIES_ENTITIES];

const PLATFORM_TABLES = ['employee', 'organization', 'tenant', 'time_off_balance', 'time_off_policy'];

describe('the repositories of the time-off policies plugin', () => {
	let directory: string;
	let app: TestingModule;
	let ids: Record<string, string>;

	const provided = <T>(repository: new (...args: never[]) => T): T =>
		app.select(TimeOffPoliciesModule).get<T>(repository as never, { strict: true });
	const scope = () => ({ tenantId: ids['tenant'], organizationId: ids['organization'] });

	beforeAll(async () => {
		directory = mkdtempSync(join(tmpdir(), 'time-off-policies-repositories-'));
		const database = join(directory, 'time-off.sqlite3');
		app = await Test.createTestingModule({
			imports: [
				TypeOrmModule.forRoot({ type: 'better-sqlite3', database, entities: ENTITIES, synchronize: false }),
				MikroOrmModule.forRoot({
					driver: BetterSqliteDriver,
					dbName: database,
					entities: ENTITIES,
					namingStrategy: EntityCaseNamingStrategy,
					allowGlobalContext: true
				}),
				TimeOffPoliciesModule
			]
		}).compile();
		await app.init();

		const dataSource = app.get(DataSource);
		ids = {};
		for (const table of PLATFORM_TABLES) {
			ids[table] = randomUUID();
			await dataSource.query(`CREATE TABLE "${table}" ("id" varchar PRIMARY KEY NOT NULL)`);
			await dataSource.query(`INSERT INTO "${table}" ("id") VALUES (?)`, [ids[table]]);
		}
		const queryRunner = dataSource.createQueryRunner();
		await new CreateTimeOffLedgerAndAccrualTables1791000097100().up(queryRunner);
		await queryRunner.release();
	}, 120_000);

	afterAll(async () => {
		await app?.close();
		rmSync(directory, { recursive: true, force: true });
		if (previousOrm === undefined) {
			delete process.env['DB_ORM'];
		} else {
			process.env['DB_ORM'] = previousOrm;
		}
	});

	it.each(TIME_OFF_POLICIES_REPOSITORIES.map((repository) => [repository.name, repository] as const))(
		'%s is built by Nest and reads its table',
		async (_name, repository) => {
			const built = provided<{ count(): Promise<number> }>(repository as never);

			expect(built).toBeInstanceOf(repository);
			await expect(built.count()).resolves.toBe(0);
		}
	);

	it('keep a ledger entry with its amount as a number and its derivation as it was, written by either ORM', async () => {
		const typeOrm = provided(TypeOrmTimeOffLedgerEntryRepository);
		const mikroOrm = provided(MikroOrmTimeOffLedgerEntryRepository);
		const derivation = {
			rule: 'accrual.monthly',
			base: 25,
			steps: [{ step: 'prorate', amount: 2.08, values: { fraction: 0.0833 } }]
		};
		const entry = {
			...scope(),
			balanceId: ids['time_off_balance'],
			employeeId: ids['employee'],
			policyId: ids['time_off_policy'],
			kind: LedgerEntryKindEnum.ACCRUAL,
			amount: 2.08,
			effectiveDate: '2026-01-31',
			derivation,
			actorType: ActorTypeEnum.User
		};

		await typeOrm.save(typeOrm.create({ ...entry, idempotencyKey: 'accrual:2026-01' }));
		await mikroOrm.insert({
			...entry,
			id: randomUUID(),
			createdAt: new Date(),
			updatedAt: new Date(),
			amount: -1.5,
			kind: LedgerEntryKindEnum.TAKEN,
			idempotencyKey: 'taken:1'
		});

		const readByTypeOrm = await typeOrm.find({ order: { amount: 'DESC' } });
		const readByMikroOrm = await mikroOrm.find({}, { orderBy: { amount: 'DESC' } });
		for (const rows of [readByTypeOrm, readByMikroOrm]) {
			expect(rows.map(({ amount, kind }) => ({ amount, kind }))).toEqual([
				{ amount: 2.08, kind: 'ACCRUAL' },
				{ amount: -1.5, kind: 'TAKEN' }
			]);
			expect(rows.map((row) => row.derivation)).toEqual([derivation, derivation]);
			expect(rows.map((row) => String(row.effectiveDate).slice(0, 10))).toEqual(['2026-01-31', '2026-01-31']);
			expect(rows.map((row) => row.balanceId)).toEqual([ids['time_off_balance'], ids['time_off_balance']]);
		}
	});

	it('store an amount with two decimals, written by either ORM', async () => {
		const typeOrm = provided(TypeOrmTimeOffLedgerEntryRepository);
		const entry = {
			...scope(),
			balanceId: ids['time_off_balance'],
			employeeId: ids['employee'],
			policyId: ids['time_off_policy'],
			kind: LedgerEntryKindEnum.ACCRUAL,
			amount: 1.005,
			effectiveDate: '2026-02-28',
			actorType: ActorTypeEnum.System
		};

		await typeOrm.save(typeOrm.create({ ...entry, idempotencyKey: 'rounded:1' }));
		await provided(MikroOrmTimeOffLedgerEntryRepository).insert({
			...entry,
			id: randomUUID(),
			createdAt: new Date(),
			updatedAt: new Date(),
			amount: -2.0833,
			idempotencyKey: 'rounded:2'
		});

		const stored = await app
			.get(DataSource)
			.query(
				`SELECT "amount" FROM "time_off_ledger_entry" WHERE "idempotencyKey" LIKE 'rounded:%' ORDER BY "idempotencyKey"`
			);
		expect(stored).toEqual([{ amount: 1.01 }, { amount: -2.08 }]);
	});

	it('refuse a second open assignment of a policy, and show the rule and the policies it gives in both ORMs', async () => {
		const rules = provided(TypeOrmTimeOffAssignmentRuleRepository);
		const assignments = provided(TypeOrmTimeOffPolicyAssignmentRepository);
		const policies = [{ policyId: ids['time_off_policy'], entitlementOverride: 30 }];
		const rule = await rules.save(
			rules.create({ ...scope(), name: 'Berlin office', priority: 1, policies, effectiveFrom: '2026-01-01' })
		);
		const open = {
			...scope(),
			employeeId: ids['employee'],
			policyId: ids['time_off_policy'],
			ruleId: rule.id,
			startDate: '2026-01-01',
			entitlementOverride: 30,
			source: TimeOffAssignmentSourceEnum.RULE,
			liveKey: openAssignmentKey(ids['employee'], ids['time_off_policy'])
		};

		await assignments.save(assignments.create(open));
		await expect(assignments.save(assignments.create(open))).rejects.toThrow(/UNIQUE/);

		const [readRule] = await provided(MikroOrmTimeOffAssignmentRuleRepository).findAll();
		const [readAssignment] = await provided(MikroOrmTimeOffPolicyAssignmentRepository).findAll();
		expect(readRule).toMatchObject({ name: 'Berlin office', priority: 1, policies });
		expect(readAssignment).toMatchObject({ ruleId: rule.id, entitlementOverride: 30, source: 'RULE' });
	});

	it('grant an accrual period of a balance once', async () => {
		const lines = provided(TypeOrmTimeOffAccrualLineRepository);
		const line = {
			...scope(),
			balanceId: ids['time_off_balance'],
			employeeId: ids['employee'],
			policyId: ids['time_off_policy'],
			periodFrom: '2026-01-01',
			periodTo: '2026-01-31',
			dueDate: '2026-01-31',
			amount: 2.08,
			status: TimeOffAccrualLineStatusEnum.PLANNED,
			source: TimeOffAccrualLineSourceEnum.SCHEDULE
		};

		await lines.save(lines.create(line));
		await expect(lines.save(lines.create(line))).rejects.toThrow(/UNIQUE/);

		const [read] = await provided(MikroOrmTimeOffAccrualLineRepository).findAll();
		expect(read).toMatchObject({ amount: 2.08, status: 'PLANNED', failureReason: null, ledgerEntryId: null });
	});
});
