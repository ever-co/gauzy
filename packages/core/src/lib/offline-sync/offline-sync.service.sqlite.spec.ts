// The dialect helpers read DB_TYPE once, when @gauzy/config loads: the entities map for the embedded database.
jest.mock('@gauzy/config', () => {
	process.env.DB_TYPE = 'better-sqlite3';
	return jest.requireActual('@gauzy/config');
});

import '../core/entities/internal';

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, Logger } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { DataSource, EntityTarget, ObjectLiteral } from 'typeorm';
import {
	ID,
	IOfflineOperationDecision,
	IOfflineOperationInput,
	IOfflineOperationKind,
	IOfflineSyncBatchResult,
	IdempotencyOutcome,
	OfflineExceptionStatus,
	OfflineOperationOutcome
} from '@gauzy/contracts';
import { TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { RequestContext } from '../core/context';
import { CrudService } from '../core/crud/crud.service';
import { ApiErrorCode } from '../core/errors/api-error-codes';
import { MultiORMEnum } from '../core/utils';
import { createPlatformDataSource } from '../database/embedded-transaction-queue';
import { Organization, Tenant } from '../core/entities/internal';
import { CreateIdempotencyKeyTable1791000000010 } from '../database/migrations/1791000000010-CreateIdempotencyKeyTable';
import { ScopeIdempotencyKeyByTenant1791000000557 } from '../database/migrations/1791000000557-ScopeIdempotencyKeyByTenant';
import { AddOfflineSyncTables1791000085920 } from '../database/migrations/1791000085920-AddOfflineSyncTables';
import { IdempotencyKey } from '../idempotency/idempotency-key.entity';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { TypeOrmIdempotencyKeyRepository } from '../idempotency/repository/type-orm-idempotency-key.repository';
import { OfflineException } from './offline-exception.entity';
import { OfflineExceptionService } from './offline-exception.service';
import { OfflineOperation } from './offline-operation.entity';
import { OfflineOperationService } from './offline-operation.service';
import { OfflineOperationKindRegistry } from './offline-operation-kinds.registry';
import { OfflineSyncService } from './offline-sync.service';
import { TypeOrmOfflineExceptionRepository } from './repository/type-orm-offline-exception.repository';
import { TypeOrmOfflineOperationRepository } from './repository/type-orm-offline-operation.repository';

/**
 * The offline sync on a real SQLite database, built by the migrations of the retry keys and of the offline tables,
 * with fake kinds standing in for the features: a pick that takes stock from a bin, a count that needs its own
 * permission, and a kind that fails once.
 */

/** Booting the whole entity graph on SQLite takes a while. */
const TIMEOUT = 600_000;

const TENANT = '9b000000-0000-4000-8000-00000000000a';
const ORGANIZATION = '9b000000-0000-4000-8000-0000000000a1';
const MARIE = '9b000000-0000-4000-8000-0000000000b1';
const SAM = '9b000000-0000-4000-8000-0000000000b2';
const PAUL = '9b000000-0000-4000-8000-0000000000b3';
const OLGA = '9b000000-0000-4000-8000-0000000000b4';
const OTHER_ORGANIZATION = '9b000000-0000-4000-8000-0000000000a2';
const TASK = '9b000000-0000-4000-8000-0000000000c1';
const OTHER_TASK = '9b000000-0000-4000-8000-0000000000c2';

const PICK = 'FLOOR_PICK';
const COUNT = 'FLOOR_COUNT';
const SUPERVISE = 'FLOOR_SUPERVISE';

interface IPickPayload {
	binId: string;
	quantity: number;
}

function typeNameOf(type: unknown): string {
	if (typeof type === 'function') {
		return type.name.toLowerCase();
	}
	return String(type).toLowerCase();
}

/** Where a held attempt waits: `reach` says it waits, `released` lets it go on. */
interface IHold {
	reach: () => void;
	released: Promise<void>;
}

/** How a test holds an attempt: `reached` settles once the attempt waits, `release` lets it go on. */
interface IHoldHandle {
	reached: Promise<void>;
	release: () => void;
}

function newHold(): { hold: IHold; handle: IHoldHandle } {
	let reach: () => void = () => undefined;
	let release: () => void = () => undefined;
	const reached = new Promise<void>((resolve) => {
		reach = resolve;
	});
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { hold: { reach, released }, handle: { reached, release } };
}

async function waitOn(hold: IHold | null | undefined): Promise<void> {
	if (!hold) {
		return;
	}
	hold.reach();
	await hold.released;
}

/** A value for a NOT NULL column without a default that a row leaves out. */
function placeholder(type: unknown): unknown {
	const name = typeNameOf(type);
	if (/int|number|numeric|decimal|real|float|double/.test(name)) {
		return 0;
	}
	if (/bool/.test(name)) {
		return false;
	}
	if (/date|time/.test(name)) {
		return new Date('2026-01-01T00:00:00Z');
	}
	return 'x';
}

describe('OfflineSyncService on SQLite', () => {
	const cls = new ClsService(new AsyncLocalStorage());
	const originalClsService = RequestContext['clsService'];
	const inRequest = (work: () => Promise<void>) => () => cls.run(work);

	let dataSource: DataSource;
	let service: OfflineSyncService;
	let stock: Map<string, number>;
	let picked: ID[];
	let counted: ID[];
	let flakyAttempts: ID[];
	let resolveAttempts: string[];
	let resolutions: string[];
	let failNextResolution: Error | null;
	let heldApply: IHold | null;
	let heldResolutions: IHold[];
	let decisions: Map<ID, IOfflineOperationDecision>;
	let tallies: number;
	let sequence = 0;

	function pickFromBin(operationId: ID, payload: IPickPayload): IOfflineOperationDecision {
		if (payload.binId === 'BIN-HOLE') {
			return {
				outcome: OfflineOperationOutcome.EXCEPTION,
				reason: 'BIN_EMPTY',
				choices: new Array<string>(1)
			};
		}
		const left = stock.get(payload.binId) ?? 0;
		if (left < payload.quantity) {
			return {
				outcome: OfflineOperationOutcome.EXCEPTION,
				reason: 'BIN_EMPTY',
				detail: { binId: payload.binId, left },
				choices: ['PICK_ELSEWHERE', 'SHORT_PICK']
			};
		}
		stock.set(payload.binId, left - payload.quantity);
		picked.push(operationId);
		return {
			outcome: OfflineOperationOutcome.APPLIED,
			result: { binId: payload.binId, left: left - payload.quantity }
		};
	}

	const pick: IOfflineOperationKind<IPickPayload> = {
		kind: 'floor.pick',
		ownerType: 'floor_task',
		permissions: [PICK],
		resolvePermissions: [SUPERVISE],
		apply: async ({ operationId, payload }) => {
			await waitWhileHeld();
			// A kind reaches one decision per operation and carries it out once, however often it is handed the operation.
			const decided = decisions.get(operationId);
			if (decided) {
				return decided;
			}
			const decision = pickFromBin(operationId, payload);
			decisions.set(operationId, decision);
			return decision;
		},
		resolve: async ({ exception, resolution }) => {
			resolveAttempts.push(`${exception.id}:${resolution}`);
			await waitOn(heldResolutions.shift());
			if (failNextResolution) {
				const failure = failNextResolution;
				failNextResolution = null;
				throw failure;
			}
			// A kind carries one choice out once per exception, however often it is handed the choice.
			const hasTakenEffect = resolutions.some((effect) => effect.startsWith(`${exception.id}:`));
			if (!hasTakenEffect) {
				resolutions.push(`${exception.id}:${resolution}`);
			}
		}
	};

	const count: IOfflineOperationKind<IPickPayload> = {
		kind: 'floor.count',
		ownerType: 'floor_task',
		permissions: [COUNT],
		resolvePermissions: [SUPERVISE],
		apply: async ({ operationId, payload }) => {
			if (payload.quantity < 0) {
				throw new BadRequestException('A count cannot be negative.');
			}
			counted.push(operationId);
			return { outcome: OfflineOperationOutcome.APPLIED };
		}
	};

	const flaky: IOfflineOperationKind = {
		kind: 'floor.flaky',
		ownerType: 'floor_task',
		permissions: [PICK],
		resolvePermissions: [SUPERVISE],
		apply: async ({ operationId }) => {
			flakyAttempts.push(operationId);
			if (flakyAttempts.length === 1) {
				throw new Error('the database went away');
			}
			return { outcome: OfflineOperationOutcome.APPLIED };
		}
	};

	/** Against the contract, answers another result each time it is handed the same operation. */
	const tally: IOfflineOperationKind = {
		kind: 'floor.tally',
		ownerType: 'floor_task',
		permissions: [PICK],
		resolvePermissions: [SUPERVISE],
		apply: async () => {
			await waitWhileHeld();
			tallies += 1;
			return { outcome: OfflineOperationOutcome.APPLIED, result: { tally: tallies } };
		}
	};

	/** Acts as one user of the organization, holding the permissions given. */
	function actAs(userId: ID, permissions: string[], organizationId: ID | null = ORGANIZATION): void {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(organizationId);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(userId);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({
			id: userId,
			tenantId: TENANT,
			employeeId: null
		} as never);
		jest.spyOn(RequestContext, 'currentPermissions').mockReturnValue(permissions as never);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) =>
			permissions.includes(permission)
		);
		jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(false);
		jest.spyOn(RequestContext, 'currentEmployeeId').mockReturnValue(null);
	}

	/** An operation as the device queued it, with a fresh client operation id unless one is given. */
	function operation(
		kind: string,
		payload: IPickPayload,
		overrides: Partial<IOfflineOperationInput> = {}
	): IOfflineOperationInput {
		sequence += 1;
		return {
			clientOperationId: `scan-${String(sequence).padStart(6, '0')}`,
			kind,
			ownerId: TASK,
			sequence,
			payload: { ...payload },
			capturedAt: '2026-11-20T08:00:00.000Z',
			...overrides
		};
	}

	const sync = (operations: IOfflineOperationInput[]) => service.syncBatch({ deviceId: 'scanner-7', operations });

	const outcomes = (batch: IOfflineSyncBatchResult) => batch.results.map((result) => result.outcome);

	const storedOperations = (): Promise<Array<{ clientOperationId: string; outcome: string }>> =>
		dataSource.query(`SELECT "clientOperationId", "outcome" FROM "offline_operation" ORDER BY "sequence"`);

	/** Holds the next pick or tally once it starts, until `release` is called; `reached` settles when it waits. */
	function holdNextApply(): IHoldHandle {
		const { hold, handle } = newHold();
		heldApply = hold;
		return handle;
	}

	async function waitWhileHeld(): Promise<void> {
		const hold = heldApply;
		heldApply = null;
		await waitOn(hold);
	}

	/** Holds the next resolution once its kind is handed the choice, until `release` is called. */
	function holdNextResolution(): IHoldHandle {
		const { hold, handle } = newHold();
		heldResolutions.push(hold);
		return handle;
	}

	/** Holds the next write that records a choice, until `release` is called. */
	function holdNextChoice(): IHoldHandle {
		const { hold, handle } = newHold();
		const update = OfflineExceptionService.prototype.update;
		let hasHeld = false;
		jest.spyOn(OfflineExceptionService.prototype, 'update').mockImplementation(async function (
			this: OfflineExceptionService,
			...args: Parameters<OfflineExceptionService['update']>
		) {
			const [, patch] = args;
			const recordsChoice = typeof (patch as { resolution?: unknown }).resolution === 'string';
			if (recordsChoice && !hasHeld) {
				hasHeld = true;
				await waitOn(hold);
			}
			return update.apply(this, args);
		});
		return handle;
	}

	/** Makes the next retry key claimed look claimed long ago, as when the attempt holding it stalls past its lease. */
	function stallNextClaim(): void {
		const claim = IdempotencyService.prototype.claim;
		let hasStalled = false;
		jest.spyOn(IdempotencyService.prototype, 'claim').mockImplementation(async function (
			this: IdempotencyService,
			...args: Parameters<IdempotencyService['claim']>
		) {
			const claimed = await claim.apply(this, args);
			const isClaimed = claimed.outcome === IdempotencyOutcome.CLAIMED;
			if (isClaimed && !hasStalled) {
				hasStalled = true;
				const longAgo = new Date(Date.now() - 3 * IdempotencyService.DEFAULT_STALE_LOCK_MS);
				claimed.record.lockedAt = longAgo;
				await dataSource.getRepository(IdempotencyKey).update(claimed.record.id, { lockedAt: longAgo });
			}
			return claimed;
		});
	}

	/** Lets the lease of every retry key still held go stale, as when the upload holding it was interrupted. */
	const letLeasesGoStale = () =>
		dataSource.query(
			`UPDATE "idempotency_key" SET "lockedAt" = '2000-01-01 00:00:00' WHERE "status" = 'IN_PROGRESS'`
		);

	/** Makes the next write that settles an operation with `outcome` fail, as when the database goes away. */
	function failSettlingOnce(outcome: OfflineOperationOutcome): void {
		const update = OfflineOperationService.prototype.update;
		let hasFailed = false;
		jest.spyOn(OfflineOperationService.prototype, 'update').mockImplementation(async function (
			this: OfflineOperationService,
			...args: Parameters<OfflineOperationService['update']>
		) {
			const [, patch] = args;
			const settlesWithOutcome = (patch as { outcome?: string }).outcome === outcome;
			if (settlesWithOutcome && !hasFailed) {
				hasFailed = true;
				throw new Error('the database went away');
			}
			return update.apply(this, args);
		});
	}

	/** Inserts a row with the columns given and a placeholder in every other NOT NULL column without a default. */
	async function insertRow(entity: EntityTarget<ObjectLiteral>, row: Record<string, unknown>): Promise<void> {
		const metadata = dataSource.getMetadata(entity);
		const values: Record<string, unknown> = { ...row };
		for (const column of metadata.columns) {
			const needsNoValue =
				column.isNullable ||
				column.default !== undefined ||
				column.isGenerated ||
				column.isCreateDate ||
				column.isUpdateDate ||
				column.isVirtual ||
				!!column.relationMetadata;
			if (column.propertyName in values || needsNoValue) {
				continue;
			}
			values[column.propertyName] = placeholder(column.type);
		}
		await dataSource.createQueryBuilder().insert().into(entity).values(values).execute();
	}

	beforeAll(async () => {
		RequestContext.setClsService(cls);
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		const { coreEntities } = require('../core/entities');
		dataSource = await createPlatformDataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: coreEntities,
			synchronize: true,
			logging: false,
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
		});
		await dataSource.initialize();
		await insertRow(Tenant, { id: TENANT, name: 'Acme' });
		await insertRow(Organization, { id: ORGANIZATION, tenantId: TENANT, name: 'Acme Warehouse' });
		await insertRow(Organization, { id: OTHER_ORGANIZATION, tenantId: TENANT, name: 'Acme Depot' });

		// The tables under test are the ones the migrations create, not the ones the entities would.
		const runner = dataSource.createQueryRunner();
		for (const table of ['offline_exception', 'offline_operation', 'idempotency_key']) {
			await runner.query(`DROP TABLE "${table}"`);
		}
		await new CreateIdempotencyKeyTable1791000000010().up(runner);
		await new ScopeIdempotencyKeyByTenant1791000000557().up(runner);
		await new AddOfflineSyncTables1791000085920().up(runner);
		await runner.release();
	}, TIMEOUT);

	afterAll(async () => {
		RequestContext.setClsService(originalClsService);
		jest.restoreAllMocks();
		await dataSource?.destroy();
	});

	beforeEach(async () => {
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		await dataSource.query(`DELETE FROM "offline_exception"`);
		await dataSource.query(`DELETE FROM "offline_operation"`);
		await dataSource.query(`DELETE FROM "idempotency_key"`);
		stock = new Map([
			['BIN-A1', 10],
			['BIN-B2', 0]
		]);
		picked = [];
		counted = [];
		flakyAttempts = [];
		resolveAttempts = [];
		resolutions = [];
		failNextResolution = null;
		heldApply = null;
		heldResolutions = [];
		decisions = new Map();
		tallies = 0;

		const kinds = new OfflineOperationKindRegistry();
		kinds.register(pick);
		kinds.register(count);
		kinds.register(flaky);
		kinds.register(tally);
		service = new OfflineSyncService(
			kinds,
			new OfflineOperationService(
				new TypeOrmOfflineOperationRepository(dataSource.getRepository(OfflineOperation)),
				{} as never
			),
			new OfflineExceptionService(
				new TypeOrmOfflineExceptionRepository(dataSource.getRepository(OfflineException)),
				{} as never
			),
			new IdempotencyService(
				new TypeOrmIdempotencyKeyRepository(dataSource.getRepository(IdempotencyKey)),
				{} as never
			)
		);
		actAs(MARIE, [PICK]);
	});

	afterEach(() => {
		jest.restoreAllMocks();
		RequestContext.setClsService(cls);
	});

	it(
		'applies each operation once, in the order the device queued it',
		inRequest(async () => {
			const first = operation('floor.pick', { binId: 'BIN-A1', quantity: 1 });
			const second = operation('floor.pick', { binId: 'BIN-A1', quantity: 2 });
			const third = operation('floor.pick', { binId: 'BIN-A1', quantity: 3 });

			const batch = await sync([third, first, second]);

			expect(batch.results.map((result) => result.clientOperationId)).toEqual([
				first.clientOperationId,
				second.clientOperationId,
				third.clientOperationId
			]);
			expect(outcomes(batch)).toEqual(['APPLIED', 'APPLIED', 'APPLIED']);
			expect(batch.results.map((result) => result.result)).toEqual([
				{ binId: 'BIN-A1', left: 9 },
				{ binId: 'BIN-A1', left: 7 },
				{ binId: 'BIN-A1', left: 4 }
			]);
			expect(picked).toEqual(batch.results.map((result) => result.operationId));
			expect(stock.get('BIN-A1')).toBe(4);
			expect((await storedOperations()).map((row) => row.outcome)).toEqual(['APPLIED', 'APPLIED', 'APPLIED']);
		}),
		TIMEOUT
	);

	it(
		'answers a replayed batch with the first answers and applies nothing twice',
		inRequest(async () => {
			const operations = [
				operation('floor.pick', { binId: 'BIN-A1', quantity: 1 }),
				operation('floor.pick', { binId: 'BIN-A1', quantity: 2 })
			];
			const first = await sync(operations);

			const replay = await sync(operations);

			expect(outcomes(replay)).toEqual(['DUPLICATE', 'DUPLICATE']);
			expect(replay.results.map((result) => result.originalOutcome)).toEqual(['APPLIED', 'APPLIED']);
			expect(replay.results.map((result) => result.operationId)).toEqual(
				first.results.map((result) => result.operationId)
			);
			expect(replay.results.map((result) => result.result)).toEqual(first.results.map((result) => result.result));
			expect(picked).toHaveLength(2);
			expect(stock.get('BIN-A1')).toBe(7);
			expect(await storedOperations()).toHaveLength(2);
		}),
		TIMEOUT
	);

	it(
		'still applies nothing twice once the retry keys of the first upload are gone',
		inRequest(async () => {
			const operations = [operation('floor.pick', { binId: 'BIN-A1', quantity: 4 })];
			await sync(operations);
			await dataSource.query(`DELETE FROM "idempotency_key"`);

			const replay = await sync(operations);

			expect(outcomes(replay)).toEqual(['DUPLICATE']);
			expect(replay.results[0].originalOutcome).toBe(OfflineOperationOutcome.APPLIED);
			expect(picked).toHaveLength(1);
			expect(stock.get('BIN-A1')).toBe(6);
		}),
		TIMEOUT
	);

	it(
		'keeps a pick from an emptied bin as an exception with its choices, and applies the rest of the batch',
		inRequest(async () => {
			const operations = [
				operation('floor.pick', { binId: 'BIN-B2', quantity: 1 }),
				operation('floor.pick', { binId: 'BIN-A1', quantity: 1 })
			];

			const batch = await sync(operations);

			expect(outcomes(batch)).toEqual(['EXCEPTION', 'APPLIED']);
			const exceptions = await dataSource.query(
				`SELECT "id", "operationId", "kind", "ownerType", "ownerId", "reason", "choices", "status" FROM "offline_exception"`
			);
			expect(exceptions).toEqual([
				{
					id: batch.results[0].exceptionId,
					operationId: batch.results[0].operationId,
					kind: 'floor.pick',
					ownerType: 'floor_task',
					ownerId: TASK,
					reason: 'BIN_EMPTY',
					choices: JSON.stringify(['PICK_ELSEWHERE', 'SHORT_PICK']),
					status: 'OPEN'
				}
			]);
			expect(stock.get('BIN-A1')).toBe(9);

			const replay = await sync(operations);

			expect(outcomes(replay)).toEqual(['DUPLICATE', 'DUPLICATE']);
			expect(replay.results[0].originalOutcome).toBe(OfflineOperationOutcome.EXCEPTION);
			expect(replay.results[0].exceptionId).toBe(batch.results[0].exceptionId);
			expect(await dataSource.query(`SELECT "id" FROM "offline_exception"`)).toHaveLength(1);
		}),
		TIMEOUT
	);

	it(
		'refuses an operation whose permission the caller lacks, keeps the refusal, and applies the others',
		inRequest(async () => {
			const recount = operation('floor.count', { binId: 'BIN-A1', quantity: 10 });
			const take = operation('floor.pick', { binId: 'BIN-A1', quantity: 1 });

			const batch = await sync([recount, take]);

			expect(outcomes(batch)).toEqual(['REFUSED', 'APPLIED']);
			expect(batch.results[0].error?.code).toBe(ApiErrorCode.PERMISSION_DENIED);
			expect(counted).toEqual([]);
			expect((await storedOperations()).map((row) => row.outcome)).toEqual(['REFUSED', 'APPLIED']);
			expect(
				await dataSource.query(`SELECT "error" FROM "offline_operation" WHERE "outcome" = 'REFUSED'`)
			).toEqual([{ error: 'You do not have the permission this operation needs.' }]);

			actAs(MARIE, [PICK, COUNT]);
			const replay = await sync([recount]);

			expect(outcomes(replay)).toEqual(['DUPLICATE']);
			expect(replay.results[0].originalOutcome).toBe(OfflineOperationOutcome.REFUSED);
			expect(counted).toEqual([]);
		}),
		TIMEOUT
	);

	it(
		'answers a replay only to someone who holds the permission of its kind, and keeps the first answer',
		inRequest(async () => {
			const take = operation('floor.pick', { binId: 'BIN-A1', quantity: 3 });
			await sync([take]);

			actAs(PAUL, []);
			const fromKey = await sync([take]);
			await dataSource.query(`DELETE FROM "idempotency_key"`);
			const fromLog = await sync([take]);

			for (const batch of [fromKey, fromLog]) {
				expect(outcomes(batch)).toEqual(['REFUSED']);
				expect(batch.results[0].error?.code).toBe(ApiErrorCode.PERMISSION_DENIED);
				expect(batch.results[0].result).toBeUndefined();
				expect(batch.results[0].operationId).toBeUndefined();
			}

			actAs(MARIE, [PICK]);
			const replay = await sync([take]);

			expect(outcomes(replay)).toEqual(['DUPLICATE']);
			expect(replay.results[0].result).toEqual({ binId: 'BIN-A1', left: 7 });
			expect(picked).toHaveLength(1);
			expect((await storedOperations()).map((row) => row.outcome)).toEqual(['APPLIED']);
		}),
		TIMEOUT
	);

	it(
		'refuses a client operation id sent again with other content, under the same kind or another',
		inRequest(async () => {
			actAs(MARIE, [PICK, COUNT]);
			const original = operation('floor.pick', { binId: 'BIN-A1', quantity: 2 });
			await sync([original]);

			const changed = await sync([{ ...original, payload: { binId: 'BIN-A1', quantity: 5 } }]);
			const otherKind = await sync([{ ...original, kind: 'floor.count' }]);

			for (const batch of [changed, otherKind]) {
				expect(outcomes(batch)).toEqual(['REFUSED']);
				expect(batch.results[0].error?.code).toBe(ApiErrorCode.OFFLINE_OPERATION_ID_REUSED);
			}
			expect(stock.get('BIN-A1')).toBe(8);
			expect(counted).toEqual([]);
			expect(await storedOperations()).toEqual([
				{ clientOperationId: original.clientOperationId, outcome: 'APPLIED' }
			]);
			expect(await dataSource.query(`SELECT "scope" FROM "idempotency_key"`)).toEqual([
				{ scope: 'offline:floor.pick' }
			]);
		}),
		TIMEOUT
	);

	it(
		'refuses a kind no feature registered, and stores nothing for it',
		inRequest(async () => {
			const batch = await sync([operation('floor.relocate', { binId: 'BIN-A1', quantity: 1 })]);

			expect(outcomes(batch)).toEqual(['REFUSED']);
			expect(batch.results[0].error?.code).toBe(ApiErrorCode.OFFLINE_KIND_UNKNOWN);
			expect(await storedOperations()).toEqual([]);
		}),
		TIMEOUT
	);

	it(
		'refuses an operation whose capture time no moment can be read from, and stores nothing for it',
		inRequest(async () => {
			const payload = { binId: 'BIN-A1', quantity: 1 };
			const pastMidnight = operation('floor.pick', payload, { capturedAt: '2026-11-20T24:00:01Z' });
			const noDate = operation('floor.pick', payload, { capturedAt: new Date('') });

			const batch = await sync([pastMidnight, noDate]);

			expect(outcomes(batch)).toEqual(['REFUSED', 'REFUSED']);
			expect(batch.results.map((result) => result.error?.code)).toEqual([
				ApiErrorCode.VALIDATION_FAILED,
				ApiErrorCode.VALIDATION_FAILED
			]);
			expect(picked).toEqual([]);
			expect(await storedOperations()).toEqual([]);
		}),
		TIMEOUT
	);

	it(
		'refuses for good what a kind refuses with a client error',
		inRequest(async () => {
			actAs(MARIE, [PICK, COUNT]);
			const batch = await sync([operation('floor.count', { binId: 'BIN-A1', quantity: -1 })]);

			expect(outcomes(batch)).toEqual(['REFUSED']);
			expect(batch.results[0].error).toEqual({
				code: ApiErrorCode.VALIDATION_FAILED,
				message: 'A count cannot be negative.'
			});
			expect((await storedOperations()).map((row) => row.outcome)).toEqual(['REFUSED']);
		}),
		TIMEOUT
	);

	it(
		'holds the later operations of an owner behind one that failed, and applies it once on a later upload',
		inRequest(async () => {
			const failing = operation('floor.flaky', { binId: 'BIN-A1', quantity: 0 });
			const behind = operation('floor.pick', { binId: 'BIN-A1', quantity: 1 });
			const elsewhere = operation('floor.pick', { binId: 'BIN-A1', quantity: 2 }, { ownerId: OTHER_TASK });
			const operations = [failing, behind, elsewhere];

			const first = await sync(operations);

			expect(outcomes(first)).toEqual(['RETRY', 'RETRY', 'APPLIED']);
			expect(picked).toHaveLength(1);
			expect((await storedOperations()).map((row) => row.outcome)).toEqual([null, 'APPLIED']);

			const tooSoon = await sync(operations);

			expect(outcomes(tooSoon)).toEqual(['RETRY', 'RETRY', 'DUPLICATE']);
			expect(tooSoon.results[0].retryAfterMs).toBeGreaterThan(0);
			expect(flakyAttempts).toHaveLength(1);

			// The lease of the interrupted upload has gone stale.
			await dataSource.query(
				`UPDATE "idempotency_key" SET "lockedAt" = '2000-01-01 00:00:00' WHERE "status" = 'IN_PROGRESS'`
			);
			const later = await sync(operations);

			expect(outcomes(later)).toEqual(['APPLIED', 'APPLIED', 'DUPLICATE']);
			expect(flakyAttempts).toHaveLength(2);
			expect(flakyAttempts[1]).toBe(flakyAttempts[0]);
			expect(picked).toHaveLength(2);
			expect(stock.get('BIN-A1')).toBe(7);
		}),
		TIMEOUT
	);

	it(
		'applies a batch sent twice at the same time once',
		inRequest(async () => {
			const operations = [
				operation('floor.pick', { binId: 'BIN-A1', quantity: 1 }),
				operation('floor.pick', { binId: 'BIN-A1', quantity: 1 }, { ownerId: OTHER_TASK })
			];

			const [one, two] = await Promise.all([sync(operations), sync(operations)]);

			expect(picked).toHaveLength(2);
			expect(stock.get('BIN-A1')).toBe(8);
			for (const index of [0, 1]) {
				const pair = [one.results[index].outcome, two.results[index].outcome];
				expect(pair.filter((outcome) => outcome === OfflineOperationOutcome.APPLIED)).toHaveLength(1);
			}
			expect(await storedOperations()).toHaveLength(2);
		}),
		TIMEOUT
	);

	it(
		'refuses a batch sent without an organization',
		inRequest(async () => {
			actAs(MARIE, [PICK], null);

			await expect(sync([operation('floor.pick', { binId: 'BIN-A1', quantity: 1 })])).rejects.toThrow(
				'Select an organization'
			);
			expect(picked).toEqual([]);
		}),
		TIMEOUT
	);

	it(
		'lists the exceptions only to someone who may resolve their kind',
		inRequest(async () => {
			const batch = await sync([
				operation('floor.pick', { binId: 'BIN-B2', quantity: 1 }),
				operation('floor.pick', { binId: 'BIN-B2', quantity: 1 }, { ownerId: OTHER_TASK })
			]);

			expect((await service.findExceptions()).items).toEqual([]);

			actAs(SAM, [SUPERVISE]);
			const all = await service.findExceptions();
			const ofTask = await service.findExceptions({ ownerId: TASK, status: OfflineExceptionStatus.OPEN });

			expect(all.total).toBe(2);
			expect(ofTask.items.map((exception) => exception.id)).toEqual([batch.results[0].exceptionId]);
			expect(ofTask.items[0].choices).toEqual(['PICK_ELSEWHERE', 'SHORT_PICK']);
		}),
		TIMEOUT
	);

	it(
		'resolves an exception once, with one of its choices, by someone who may',
		inRequest(async () => {
			const batch = await sync([
				operation('floor.pick', { binId: 'BIN-B2', quantity: 1 }),
				operation('floor.pick', { binId: 'BIN-B2', quantity: 1 }, { ownerId: OTHER_TASK })
			]);
			const [emptied, other] = batch.results.map((result) => result.exceptionId);

			await expect(service.resolveException(emptied, { resolution: 'SHORT_PICK' })).rejects.toThrow(
				'permission that resolves'
			);

			actAs(SAM, [SUPERVISE]);
			const resolved = await service.resolveException(emptied, { resolution: 'SHORT_PICK' });

			expect(resolved).toEqual(
				expect.objectContaining({
					id: emptied,
					status: OfflineExceptionStatus.RESOLVED,
					resolution: 'SHORT_PICK',
					resolvedByUserId: SAM
				})
			);
			expect(resolutions).toEqual([`${emptied}:SHORT_PICK`]);

			const again = await service.resolveException(emptied, { resolution: 'SHORT_PICK' });
			expect(again.status).toBe(OfflineExceptionStatus.RESOLVED);
			expect(resolutions).toHaveLength(1);

			await expect(service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' })).rejects.toThrow(
				'already resolved with SHORT_PICK'
			);
			await expect(service.resolveException(other, { resolution: 'RECOUNT' })).rejects.toThrow(
				'Pick one of the choices left'
			);
			expect(resolutions).toHaveLength(1);
		}),
		TIMEOUT
	);

	it(
		'leaves an exception open when its kind refuses the choice, so a choice can be picked again',
		inRequest(async () => {
			const batch = await sync([operation('floor.pick', { binId: 'BIN-B2', quantity: 1 })]);
			const emptied = batch.results[0].exceptionId;
			actAs(SAM, [SUPERVISE]);
			failNextResolution = new ConflictException('No other bin holds this item.');

			await expect(service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' })).rejects.toThrow(
				'No other bin holds this item.'
			);
			const open = await service.findExceptions({ status: OfflineExceptionStatus.OPEN });
			expect(open.items.map((exception) => exception.id)).toEqual([emptied]);

			const resolved = await service.resolveException(emptied, { resolution: 'SHORT_PICK' });

			expect(resolved.resolution).toBe('SHORT_PICK');
			expect(resolutions).toEqual([`${emptied}:SHORT_PICK`]);
		}),
		TIMEOUT
	);
	it(
		'holds the later operations of an owner behind one left unsettled by an earlier upload',
		inRequest(async () => {
			const failing = operation('floor.flaky', { binId: 'BIN-A1', quantity: 0 });
			const behind = operation('floor.pick', { binId: 'BIN-A1', quantity: 1 });
			const elsewhere = operation('floor.pick', { binId: 'BIN-A1', quantity: 2 }, { ownerId: OTHER_TASK });

			expect(outcomes(await sync([failing]))).toEqual(['RETRY']);
			const later = await sync([behind, elsewhere]);

			expect(outcomes(later)).toEqual(['RETRY', 'APPLIED']);
			expect(later.results[0].retryAfterMs).toBeGreaterThan(0);
			expect(stock.get('BIN-A1')).toBe(8);

			// Another scanner's queue has an order of its own.
			const otherScanner = await service.syncBatch({
				deviceId: 'scanner-9',
				operations: [operation('floor.pick', { binId: 'BIN-A1', quantity: 1 })]
			});
			expect(outcomes(otherScanner)).toEqual(['APPLIED']);

			// The lease of the interrupted upload has gone stale.
			await dataSource.query(
				`UPDATE "idempotency_key" SET "lockedAt" = '2000-01-01 00:00:00' WHERE "status" = 'IN_PROGRESS'`
			);
			const resent = await sync([failing, behind]);

			expect(outcomes(resent)).toEqual(['APPLIED', 'APPLIED']);
			expect(flakyAttempts).toHaveLength(2);
			expect(stock.get('BIN-A1')).toBe(6);
		}),
		TIMEOUT
	);
	it(
		'keeps the choice a resolution carried out when recording it fails, and refuses another one',
		inRequest(async () => {
			const batch = await sync([operation('floor.pick', { binId: 'BIN-B2', quantity: 1 })]);
			const emptied = batch.results[0].exceptionId;
			actAs(SAM, [SUPERVISE]);
			const update = OfflineExceptionService.prototype.update;
			let hasFailed = false;
			jest.spyOn(OfflineExceptionService.prototype, 'update').mockImplementation(async function (
				this: OfflineExceptionService,
				...args: Parameters<OfflineExceptionService['update']>
			) {
				const [, patch] = args;
				const marksResolved = (patch as { status?: string }).status === OfflineExceptionStatus.RESOLVED;
				if (marksResolved && !hasFailed) {
					hasFailed = true;
					throw new Error('the database went away');
				}
				return update.apply(this, args);
			});

			await expect(service.resolveException(emptied, { resolution: 'SHORT_PICK' })).rejects.toThrow(
				'the database went away'
			);
			await expect(service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' })).rejects.toThrow(
				'being resolved with SHORT_PICK'
			);
			expect(resolutions).toEqual([`${emptied}:SHORT_PICK`]);

			const resolved = await service.resolveException(emptied, { resolution: 'SHORT_PICK' });

			expect(resolved.status).toBe(OfflineExceptionStatus.RESOLVED);
			expect(resolved.resolution).toBe('SHORT_PICK');
			// The same choice is handed to the kind again, which carries it out once.
			expect(resolveAttempts).toEqual([`${emptied}:SHORT_PICK`, `${emptied}:SHORT_PICK`]);
			expect(resolutions).toEqual([`${emptied}:SHORT_PICK`]);
		}),
		TIMEOUT
	);
	it(
		'resolves an exception only inside its organization, so everyone resolving it shares one lock',
		inRequest(async () => {
			const batch = await sync([operation('floor.pick', { binId: 'BIN-B2', quantity: 1 })]);
			const emptied = batch.results[0].exceptionId;
			// A tenant administrator with no organization selected reaches every organization of the tenant.
			actAs(SAM, [SUPERVISE], null);
			jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(true);

			await expect(service.resolveException(emptied, { resolution: 'SHORT_PICK' })).rejects.toThrow(
				'Select the organization'
			);
			expect(resolutions).toEqual([]);

			actAs(SAM, [SUPERVISE]);
			await service.resolveException(emptied, { resolution: 'SHORT_PICK' });

			expect(
				await dataSource.query(
					`SELECT "organizationId" FROM "idempotency_key" WHERE "scope" = 'offline-exception.resolve'`
				)
			).toEqual([{ organizationId: ORGANIZATION }]);
		}),
		TIMEOUT
	);

	it(
		'lists exceptions a page of 100 at a time unless asked for fewer, and never more than 500',
		inRequest(async () => {
			actAs(SAM, [SUPERVISE]);
			const findAll = jest.spyOn(OfflineExceptionService.prototype, 'findAll');

			await service.findExceptions();
			await service.findExceptions({ take: 20 });
			await service.findExceptions({ take: 5000 });

			expect(findAll.mock.calls.map(([options]) => options?.take)).toEqual([100, 20, 500]);
		}),
		TIMEOUT
	);

	it(
		'keys the retry key of an operation by a digest of its id, so ids that differ only in case stay apart',
		inRequest(async () => {
			const payload = { binId: 'BIN-A1', quantity: 1 };
			const upper = operation('floor.pick', payload, { clientOperationId: 'scan-CASE-0001' });
			const lower = operation('floor.pick', payload, { clientOperationId: 'scan-case-0001' });

			expect(outcomes(await sync([upper, lower]))).toEqual(['APPLIED', 'APPLIED']);

			const keys: Array<{ key: string }> = await dataSource.query(
				`SELECT "key" FROM "idempotency_key" WHERE "scope" = 'offline:floor.pick'`
			);
			expect(keys).toHaveLength(2);
			for (const { key } of keys) {
				expect(key).toMatch(/^[0-9a-f]{64}$/);
			}
			expect(new Set(keys.map(({ key }) => key)).size).toBe(2);
		}),
		TIMEOUT
	);

	it(
		'refuses an exception answer whose choices have an empty slot',
		inRequest(async () => {
			const batch = await sync([operation('floor.pick', { binId: 'BIN-HOLE', quantity: 1 })]);

			expect(outcomes(batch)).toEqual(['REFUSED']);
			expect(batch.results[0].error?.code).toBe(ApiErrorCode.OFFLINE_KIND_ANSWER_INVALID);
			expect(await dataSource.query(`SELECT "id" FROM "offline_exception"`)).toEqual([]);
		}),
		TIMEOUT
	);

	it(
		'refuses a client operation id another organization of the tenant already used, without its answer',
		inRequest(async () => {
			const take = operation('floor.pick', { binId: 'BIN-A1', quantity: 1 });
			await sync([take]);

			actAs(OLGA, [PICK], OTHER_ORGANIZATION);
			const elsewhere = await sync([take]);

			expect(outcomes(elsewhere)).toEqual(['REFUSED']);
			expect(elsewhere.results[0].error?.code).toBe(ApiErrorCode.OFFLINE_OPERATION_ID_REUSED);
			expect(elsewhere.results[0].result).toBeUndefined();
			expect(picked).toHaveLength(1);
			expect(await dataSource.query(`SELECT "organizationId" FROM "offline_operation"`)).toEqual([
				{ organizationId: ORGANIZATION }
			]);
		}),
		TIMEOUT
	);

	it(
		'settles an interrupted pick with the exception it already raised, without picking again',
		inRequest(async () => {
			const take = operation('floor.pick', { binId: 'BIN-B2', quantity: 1 });
			failSettlingOnce(OfflineOperationOutcome.EXCEPTION);

			expect(outcomes(await sync([take]))).toEqual(['RETRY']);
			const [raised] = await dataSource.query(`SELECT "id" FROM "offline_exception"`);
			stock.set('BIN-B2', 5);
			// The lease of the interrupted upload has gone stale.
			await dataSource.query(
				`UPDATE "idempotency_key" SET "lockedAt" = '2000-01-01 00:00:00' WHERE "status" = 'IN_PROGRESS'`
			);

			const resent = await sync([take]);

			expect(outcomes(resent)).toEqual(['EXCEPTION']);
			expect(resent.results[0].exceptionId).toBe(raised.id);
			expect(picked).toEqual([]);
			expect(stock.get('BIN-B2')).toBe(5);
			expect(await dataSource.query(`SELECT "id" FROM "offline_exception"`)).toHaveLength(1);
			expect((await storedOperations()).map((row) => row.outcome)).toEqual(['EXCEPTION']);
		}),
		TIMEOUT
	);

	it(
		'holds a resent operation in the place it was stored in, whatever sequence the resend names',
		inRequest(async () => {
			const failing = operation('floor.flaky', { binId: 'BIN-A1', quantity: 0 });
			const behind = operation('floor.pick', { binId: 'BIN-A1', quantity: 1 });
			failSettlingOnce(OfflineOperationOutcome.APPLIED);
			expect(outcomes(await sync([behind]))).toEqual(['RETRY']);
			expect(outcomes(await sync([failing]))).toEqual(['RETRY']);
			await letLeasesGoStale();

			const unchanged = await sync([behind]);
			const renumbered = await sync([{ ...behind, sequence: 0 }]);

			expect(outcomes(unchanged)).toEqual(['RETRY']);
			expect(outcomes(renumbered)).toEqual(['RETRY']);
			expect(picked).toHaveLength(1);
			expect((await storedOperations()).map((row) => row.outcome)).toEqual([null, null]);
		}),
		TIMEOUT
	);

	it(
		'refuses a resend its sender may not apply without settling the operation it interrupted',
		inRequest(async () => {
			const failing = operation('floor.flaky', { binId: 'BIN-A1', quantity: 0 });
			expect(outcomes(await sync([failing]))).toEqual(['RETRY']);
			await letLeasesGoStale();

			actAs(PAUL, []);
			const denied = await sync([failing]);

			expect(outcomes(denied)).toEqual(['REFUSED']);
			expect(denied.results[0].error?.code).toBe(ApiErrorCode.PERMISSION_DENIED);
			expect(denied.results[0].operationId).toBeUndefined();
			expect((await storedOperations()).map((row) => row.outcome)).toEqual([null]);

			actAs(MARIE, [PICK]);
			const recovered = await sync([failing]);

			expect(outcomes(recovered)).toEqual(['APPLIED']);
			expect(flakyAttempts).toEqual([recovered.results[0].operationId, recovered.results[0].operationId]);
		}),
		TIMEOUT
	);

	it(
		'holds an operation of a queue another upload is still receiving an earlier operation of',
		inRequest(async () => {
			const first = operation('floor.pick', { binId: 'BIN-A1', quantity: 1 });
			const second = operation('floor.pick', { binId: 'BIN-A1', quantity: 2 });
			const firstPick = holdNextApply();
			// The first upload stores its operation only once the second upload has started claiming its own.
			let letFirstIn: () => void = () => undefined;
			const secondClaiming = new Promise<void>((resolve) => {
				letFirstIn = resolve;
			});
			const create = OfflineOperationService.prototype.create;
			jest.spyOn(OfflineOperationService.prototype, 'create').mockImplementation(async function (
				this: OfflineOperationService,
				...args: Parameters<OfflineOperationService['create']>
			) {
				const [row] = args;
				if (row.clientOperationId === first.clientOperationId) {
					await secondClaiming;
				}
				return create.apply(this, args);
			});
			const claim = IdempotencyService.prototype.claim;
			const secondKey = createHash('sha256').update(second.clientOperationId).digest('hex');
			jest.spyOn(IdempotencyService.prototype, 'claim').mockImplementation(async function (
				this: IdempotencyService,
				...args: Parameters<IdempotencyService['claim']>
			) {
				const [input] = args;
				if (input.key === secondKey) {
					letFirstIn();
					await firstPick.reached;
				}
				return claim.apply(this, args);
			});

			const firstUpload = sync([first]);
			const secondUpload = await sync([second]);

			expect(outcomes(secondUpload)).toEqual(['RETRY']);
			expect(picked).toEqual([]);

			firstPick.release();
			const applied = await firstUpload;
			const resent = await sync([second]);

			expect(outcomes(applied)).toEqual(['APPLIED']);
			expect(outcomes(resent)).toEqual(['APPLIED']);
			expect(picked).toEqual([applied.results[0].operationId, resent.results[0].operationId]);
			expect(stock.get('BIN-A1')).toBe(7);
		}),
		TIMEOUT
	);

	it(
		'keeps the answer an operation was settled with when the attempt it was taken over from ends later',
		inRequest(async () => {
			const take = operation('floor.pick', { binId: 'BIN-A1', quantity: 1 });
			const firstPick = holdNextApply();
			const supersededUpload = sync([take]);
			await firstPick.reached;
			await letLeasesGoStale();

			const takeover = await sync([take]);
			firstPick.release();
			const superseded = await supersededUpload;

			expect(outcomes(takeover)).toEqual(['APPLIED']);
			expect(superseded.results).toEqual(takeover.results);
			const stored = await dataSource
				.getRepository(OfflineOperation)
				.findOneByOrFail({ clientOperationId: take.clientOperationId });
			expect(stored.result).toEqual(takeover.results[0]);
			expect(picked).toEqual([takeover.results[0].operationId]);
			expect(stock.get('BIN-A1')).toBe(9);
		}),
		TIMEOUT
	);

	it(
		'releases a retry key an upload failed but could not release, so the operation it holds applies again',
		inRequest(async () => {
			const failing = operation('floor.flaky', { binId: 'BIN-A1', quantity: 0 });
			const behind = operation('floor.pick', { binId: 'BIN-A1', quantity: 1 });
			expect(outcomes(await sync([failing]))).toEqual(['RETRY']);
			// The operation waits behind the failing one, and its key is failed but stays: releasing it fails.
			jest.spyOn(IdempotencyService.prototype, 'release').mockRejectedValueOnce(
				new Error('the database went away')
			);
			expect(outcomes(await sync([behind]))).toEqual(['RETRY']);
			await letLeasesGoStale();
			expect(outcomes(await sync([failing]))).toEqual(['APPLIED']);

			const stuck = await sync([behind]);
			const resent = await sync([behind]);

			expect(outcomes(stuck)).toEqual(['RETRY']);
			expect(outcomes(resent)).toEqual(['APPLIED']);
			expect(picked).toEqual([resent.results[0].operationId]);
			expect((await storedOperations()).map((row) => row.outcome)).toEqual(['APPLIED', 'APPLIED']);
		}),
		TIMEOUT
	);

	it(
		'never answers a failed retry key with the stored operation of another organization',
		inRequest(async () => {
			const take = operation('floor.pick', { binId: 'BIN-A1', quantity: 1 });
			await sync([take]);
			actAs(OLGA, [PICK], OTHER_ORGANIZATION);
			jest.spyOn(IdempotencyService.prototype, 'release').mockRejectedValueOnce(
				new Error('the database went away')
			);
			expect(outcomes(await sync([take]))).toEqual(['REFUSED']);

			const stuck = await sync([take]);
			const resent = await sync([take]);

			expect(outcomes(stuck)).toEqual(['RETRY']);
			expect(stuck.results[0].result).toBeUndefined();
			expect(stuck.results[0].operationId).toBeUndefined();
			expect(outcomes(resent)).toEqual(['REFUSED']);
			expect(resent.results[0].error?.code).toBe(ApiErrorCode.OFFLINE_OPERATION_ID_REUSED);
		}),
		TIMEOUT
	);

	it(
		'releases a resolution key an attempt failed but could not release, so the open exception stays resolvable',
		inRequest(async () => {
			const batch = await sync([operation('floor.pick', { binId: 'BIN-B2', quantity: 1 })]);
			const emptied = batch.results[0].exceptionId;
			actAs(SAM, [SUPERVISE]);
			failNextResolution = new ConflictException('No other bin holds this item.');
			jest.spyOn(IdempotencyService.prototype, 'release').mockRejectedValueOnce(
				new Error('the database went away')
			);
			await expect(service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' })).rejects.toThrow(
				'No other bin holds this item.'
			);

			await expect(service.resolveException(emptied, { resolution: 'SHORT_PICK' })).rejects.toMatchObject({
				code: ApiErrorCode.IDEMPOTENCY_IN_PROGRESS
			});
			const resolved = await service.resolveException(emptied, { resolution: 'SHORT_PICK' });

			expect(resolved.status).toBe(OfflineExceptionStatus.RESOLVED);
			expect(resolved.resolution).toBe('SHORT_PICK');
			expect(resolutions).toEqual([`${emptied}:SHORT_PICK`]);
		}),
		TIMEOUT
	);

	it(
		'keeps a choice its kind failed to carry out for a reason other than a refusal, and refuses another one',
		inRequest(async () => {
			const batch = await sync([operation('floor.pick', { binId: 'BIN-B2', quantity: 1 })]);
			const emptied = batch.results[0].exceptionId;
			actAs(SAM, [SUPERVISE]);
			// The kind may have carried the choice out before it failed, as on a timeout after its commit.
			failNextResolution = new Error('the bin service timed out');

			await expect(service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' })).rejects.toThrow(
				'the bin service timed out'
			);
			await expect(service.resolveException(emptied, { resolution: 'SHORT_PICK' })).rejects.toThrow(
				'being resolved with PICK_ELSEWHERE'
			);
			const resolved = await service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' });

			expect(resolved.status).toBe(OfflineExceptionStatus.RESOLVED);
			expect(resolved.resolution).toBe('PICK_ELSEWHERE');
			expect(resolutions).toEqual([`${emptied}:PICK_ELSEWHERE`]);
		}),
		TIMEOUT
	);

	it(
		'records a choice only while none is recorded, so an attempt that read the exception earlier is refused',
		inRequest(async () => {
			const batch = await sync([operation('floor.pick', { binId: 'BIN-B2', quantity: 1 })]);
			const emptied = batch.results[0].exceptionId;
			actAs(SAM, [SUPERVISE]);
			const update = OfflineExceptionService.prototype.update;
			let hasRaced = false;
			jest.spyOn(OfflineExceptionService.prototype, 'update').mockImplementation(async function (
				this: OfflineExceptionService,
				...args: Parameters<OfflineExceptionService['update']>
			) {
				const [, patch] = args;
				const recordsChoice = typeof (patch as { resolution?: unknown }).resolution === 'string';
				if (recordsChoice && !hasRaced) {
					hasRaced = true;
					// An attempt that took over this one's stale lease records its own choice first.
					await dataSource.query(`UPDATE "offline_exception" SET "resolution" = ? WHERE "id" = ?`, [
						'PICK_ELSEWHERE',
						emptied
					]);
				}
				return update.apply(this, args);
			});

			await expect(service.resolveException(emptied, { resolution: 'SHORT_PICK' })).rejects.toThrow(
				'being resolved with PICK_ELSEWHERE'
			);

			expect(resolveAttempts).toEqual([]);
			expect(await dataSource.query(`SELECT "resolution", "status" FROM "offline_exception"`)).toEqual([
				{ resolution: 'PICK_ELSEWHERE', status: 'OPEN' }
			]);
		}),
		TIMEOUT
	);

	it(
		'holds a queue only behind the operations of its own organization',
		inRequest(async () => {
			actAs(OLGA, [PICK], OTHER_ORGANIZATION);
			expect(outcomes(await sync([operation('floor.flaky', { binId: 'BIN-A1', quantity: 0 })]))).toEqual([
				'RETRY'
			]);
			// A tenant administrator reaches every organization of the tenant.
			actAs(MARIE, [PICK]);
			jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(true);

			const batch = await sync([operation('floor.pick', { binId: 'BIN-A1', quantity: 1 })]);

			expect(outcomes(batch)).toEqual(['APPLIED']);
			expect(stock.get('BIN-A1')).toBe(9);
		}),
		TIMEOUT
	);

	it(
		'holds a queue and finds its exceptions whatever letter case the owner id is sent in',
		inRequest(async () => {
			expect(outcomes(await sync([operation('floor.flaky', { binId: 'BIN-A1', quantity: 0 })]))).toEqual([
				'RETRY'
			]);
			const shouted = operation('floor.pick', { binId: 'BIN-A1', quantity: 1 }, { ownerId: TASK.toUpperCase() });

			expect(outcomes(await sync([shouted]))).toEqual(['RETRY']);
			expect(stock.get('BIN-A1')).toBe(10);

			const emptied = operation(
				'floor.pick',
				{ binId: 'BIN-B2', quantity: 1 },
				{ ownerId: OTHER_TASK.toUpperCase() }
			);
			expect(outcomes(await sync([emptied]))).toEqual(['EXCEPTION']);
			actAs(SAM, [SUPERVISE]);

			const found = await service.findExceptions({ ownerId: OTHER_TASK });

			expect(found.items.map((exception) => exception.ownerId)).toEqual([OTHER_TASK]);
			expect(await dataSource.query(`SELECT DISTINCT "ownerId" FROM "offline_operation" ORDER BY 1`)).toEqual([
				{ ownerId: TASK },
				{ ownerId: OTHER_TASK }
			]);
		}),
		TIMEOUT
	);

	it(
		'lets an operation apply before a later one of its queue resent in the same upload under an earlier sequence',
		inRequest(async () => {
			const failing = operation('floor.flaky', { binId: 'BIN-A1', quantity: 0 });
			const behind = operation('floor.pick', { binId: 'BIN-A1', quantity: 1 });
			expect(outcomes(await sync([failing]))).toEqual(['RETRY']);
			expect(outcomes(await sync([behind]))).toEqual(['RETRY']);
			await letLeasesGoStale();

			const renumbered = await sync([{ ...behind, sequence: 0 }, failing]);

			expect(renumbered.results.map((result) => result.clientOperationId)).toEqual([
				behind.clientOperationId,
				failing.clientOperationId
			]);
			expect(outcomes(renumbered)).toEqual(['RETRY', 'APPLIED']);
			expect(outcomes(await sync([behind]))).toEqual(['APPLIED']);
			expect(stock.get('BIN-A1')).toBe(9);
		}),
		TIMEOUT
	);

	it(
		'holds an upload behind a resent operation only in the queue that operation waits in',
		inRequest(async () => {
			const otherScanner = (operations: IOfflineOperationInput[]) =>
				service.syncBatch({ deviceId: 'scanner-9', operations });
			const failing = operation('floor.flaky', { binId: 'BIN-A1', quantity: 0 });
			const behind = operation('floor.pick', { binId: 'BIN-A1', quantity: 1 });
			expect(outcomes(await otherScanner([failing]))).toEqual(['RETRY']);
			expect(outcomes(await otherScanner([behind]))).toEqual(['RETRY']);
			const fresh = operation('floor.pick', { binId: 'BIN-A1', quantity: 2 });

			const batch = await sync([behind, fresh]);

			expect(outcomes(batch)).toEqual(['RETRY', 'APPLIED']);
			expect(stock.get('BIN-A1')).toBe(8);
		}),
		TIMEOUT
	);

	it(
		'keeps the first answer stored when the attempt taken over from reaches another decision later',
		inRequest(async () => {
			const tallied = operation('floor.tally', { binId: 'BIN-A1', quantity: 1 });
			const firstTally = holdNextApply();
			const supersededUpload = sync([tallied]);
			await firstTally.reached;
			await letLeasesGoStale();

			const takeover = await sync([tallied]);
			firstTally.release();
			const superseded = await supersededUpload;

			expect(tallies).toBe(2);
			expect(takeover.results[0].result).toEqual({ tally: 1 });
			expect(superseded.results).toEqual(takeover.results);
			const stored = await dataSource
				.getRepository(OfflineOperation)
				.findOneByOrFail({ clientOperationId: tallied.clientOperationId });
			expect(stored.result).toEqual(takeover.results[0]);
		}),
		TIMEOUT
	);

	it(
		'leaves the resolution key of an attempt that took over a stalled one alone when the stalled one fails',
		inRequest(async () => {
			const batch = await sync([operation('floor.pick', { binId: 'BIN-B2', quantity: 1 })]);
			const emptied = batch.results[0].exceptionId;
			actAs(SAM, [SUPERVISE]);
			stallNextClaim();
			const stalledChoice = holdNextChoice();
			const takeoverResolution = holdNextResolution();

			const stalledAttempt = service.resolveException(emptied, { resolution: 'SHORT_PICK' });
			await stalledChoice.reached;
			const takeoverAttempt = service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' });
			await takeoverResolution.reached;
			stalledChoice.release();

			await expect(stalledAttempt).rejects.toThrow('being resolved with PICK_ELSEWHERE');
			await expect(service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' })).rejects.toMatchObject({
				code: ApiErrorCode.IDEMPOTENCY_IN_PROGRESS
			});
			takeoverResolution.release();
			const resolved = await takeoverAttempt;

			expect(resolved.resolution).toBe('PICK_ELSEWHERE');
			expect(resolveAttempts).toEqual([`${emptied}:PICK_ELSEWHERE`]);
		}),
		TIMEOUT
	);

	it(
		'records its choice again when the choice it lost to is forgotten before it reads the exception again',
		inRequest(async () => {
			const batch = await sync([operation('floor.pick', { binId: 'BIN-B2', quantity: 1 })]);
			const emptied = batch.results[0].exceptionId;
			actAs(SAM, [SUPERVISE]);
			const update = OfflineExceptionService.prototype.update;
			let hasRaced = false;
			jest.spyOn(OfflineExceptionService.prototype, 'update').mockImplementation(async function (
				this: OfflineExceptionService,
				...args: Parameters<OfflineExceptionService['update']>
			) {
				const [, patch] = args;
				const recordsChoice = typeof (patch as { resolution?: unknown }).resolution === 'string';
				if (!recordsChoice || hasRaced) {
					return update.apply(this, args);
				}
				hasRaced = true;
				// Another attempt records its choice first, then forgets it when its kind refuses it.
				await dataSource.query(`UPDATE "offline_exception" SET "resolution" = ? WHERE "id" = ?`, [
					'PICK_ELSEWHERE',
					emptied
				]);
				try {
					return await update.apply(this, args);
				} finally {
					await dataSource.query(`UPDATE "offline_exception" SET "resolution" = NULL WHERE "id" = ?`, [
						emptied
					]);
				}
			});

			const resolved = await service.resolveException(emptied, { resolution: 'SHORT_PICK' });

			expect(resolved).toEqual(
				expect.objectContaining({
					status: OfflineExceptionStatus.RESOLVED,
					resolution: 'SHORT_PICK',
					resolvedByUserId: SAM
				})
			);
			expect(resolutions).toEqual([`${emptied}:SHORT_PICK`]);
		}),
		TIMEOUT
	);

	it(
		'keeps the choice another attempt resolved an exception with when a stalled attempt is then refused it',
		inRequest(async () => {
			const batch = await sync([operation('floor.pick', { binId: 'BIN-B2', quantity: 1 })]);
			const emptied = batch.results[0].exceptionId;
			actAs(SAM, [SUPERVISE]);
			stallNextClaim();
			const stalledResolution = holdNextResolution();
			const stalledAttempt = service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' });
			await stalledResolution.reached;

			const resolved = await service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' });
			failNextResolution = new ConflictException('This pick was moved already.');
			stalledResolution.release();

			expect(resolved.status).toBe(OfflineExceptionStatus.RESOLVED);
			// The choice is not forgotten, so the stalled attempt is asked to try again rather than told it was refused.
			await expect(stalledAttempt).rejects.toMatchObject({ code: ApiErrorCode.IDEMPOTENCY_IN_PROGRESS });
			expect(await dataSource.query(`SELECT "resolution", "status" FROM "offline_exception"`)).toEqual([
				{ resolution: 'PICK_ELSEWHERE', status: 'RESOLVED' }
			]);
			const replayed = await service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' });
			expect(replayed.resolution).toBe('PICK_ELSEWHERE');
		}),
		TIMEOUT
	);

	it(
		'keeps a choice an attempt that took over a stalled one is still carrying out when the stalled one is refused it',
		inRequest(async () => {
			const batch = await sync([operation('floor.pick', { binId: 'BIN-B2', quantity: 1 })]);
			const emptied = batch.results[0].exceptionId;
			actAs(SAM, [SUPERVISE]);
			stallNextClaim();
			const stalledResolution = holdNextResolution();
			const stalledAttempt = service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' });
			await stalledResolution.reached;
			const takeoverResolution = holdNextResolution();
			const takeoverAttempt = service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' });
			await takeoverResolution.reached;

			failNextResolution = new ConflictException('No other bin holds this item.');
			stalledResolution.release();

			await expect(stalledAttempt).rejects.toMatchObject({ code: ApiErrorCode.IDEMPOTENCY_IN_PROGRESS });
			expect(await dataSource.query(`SELECT "resolution", "status" FROM "offline_exception"`)).toEqual([
				{ resolution: 'PICK_ELSEWHERE', status: 'OPEN' }
			]);
			takeoverResolution.release();
			const resolved = await takeoverAttempt;

			expect(resolved.status).toBe(OfflineExceptionStatus.RESOLVED);
			expect(resolved.resolution).toBe('PICK_ELSEWHERE');
			expect(resolutions).toEqual([`${emptied}:PICK_ELSEWHERE`]);
		}),
		TIMEOUT
	);

	it(
		'never marks an exception resolved once the choice its attempt carried out is no longer the recorded one',
		inRequest(async () => {
			const batch = await sync([operation('floor.pick', { binId: 'BIN-B2', quantity: 1 })]);
			const emptied = batch.results[0].exceptionId;
			actAs(SAM, [SUPERVISE]);
			const resolution = holdNextResolution();
			const attempt = service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' });
			await resolution.reached;
			// Meanwhile the choice was forgotten, and another attempt recorded its own.
			await dataSource.query(`UPDATE "offline_exception" SET "resolution" = ? WHERE "id" = ?`, [
				'SHORT_PICK',
				emptied
			]);
			resolution.release();

			await expect(attempt).rejects.toThrow('being resolved with SHORT_PICK');
			expect(await dataSource.query(`SELECT "resolution", "status" FROM "offline_exception"`)).toEqual([
				{ resolution: 'SHORT_PICK', status: 'OPEN' }
			]);
		}),
		TIMEOUT
	);

	it(
		'keeps the time an exception was resolved at when a later attempt carries the same choice out',
		inRequest(async () => {
			const batch = await sync([operation('floor.pick', { binId: 'BIN-B2', quantity: 1 })]);
			const emptied = batch.results[0].exceptionId;
			actAs(SAM, [SUPERVISE]);
			const resolution = holdNextResolution();
			const attempt = service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' });
			await resolution.reached;
			// Meanwhile an attempt that took this one over resolved the exception with the same choice.
			await dataSource.query(
				`UPDATE "offline_exception" SET "status" = 'RESOLVED', "resolvedAt" = '2026-11-20 10:00:00.000' WHERE "id" = ?`,
				[emptied]
			);
			resolution.release();

			const resolved = await attempt;

			expect(resolved.status).toBe(OfflineExceptionStatus.RESOLVED);
			expect(resolved.resolution).toBe('PICK_ELSEWHERE');
			expect(await dataSource.query(`SELECT "resolvedAt" FROM "offline_exception"`)).toEqual([
				{ resolvedAt: '2026-11-20 10:00:00.000' }
			]);
		}),
		TIMEOUT
	);

	it(
		'holds an upload behind a resend another upload is applying only from the place it was stored in',
		inRequest(async () => {
			const take = operation('floor.pick', { binId: 'BIN-A1', quantity: 1 });
			const inFlight = holdNextApply();
			const firstUpload = sync([take]);
			await inFlight.reached;
			const earlier = operation('floor.pick', { binId: 'BIN-A1', quantity: 2 }, { sequence: 1 });

			const batch = await sync([{ ...take, sequence: 0 }, earlier]);

			expect(outcomes(batch)).toEqual(['RETRY', 'APPLIED']);
			inFlight.release();
			expect(outcomes(await firstUpload)).toEqual(['APPLIED']);
			expect(stock.get('BIN-A1')).toBe(7);
		}),
		TIMEOUT
	);

	it(
		'forgets a refused choice before its key is released, so no request carries the choice out meanwhile',
		inRequest(async () => {
			const batch = await sync([operation('floor.pick', { binId: 'BIN-B2', quantity: 1 })]);
			const emptied = batch.results[0].exceptionId;
			actAs(SAM, [SUPERVISE]);
			failNextResolution = new ConflictException('No other bin holds this item.');
			const racers: Array<Promise<unknown>> = [];
			let freshResolution: IHoldHandle | null = null;
			const forget = OfflineExceptionService.prototype.forgetChoiceIfOpen;
			let hasRaced = false;
			jest.spyOn(OfflineExceptionService.prototype, 'forgetChoiceIfOpen').mockImplementation(async function (
				this: OfflineExceptionService,
				...args: Parameters<OfflineExceptionService['forgetChoiceIfOpen']>
			) {
				if (!hasRaced) {
					hasRaced = true;
					// A replay of the key, then a fresh pick of the same choice, arrive while the refused one is forgotten.
					const pickAgain = () =>
						service
							.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' })
							.catch((error: unknown) => error);
					racers.push(pickAgain());
					await racers[0];
					freshResolution = holdNextResolution();
					racers.push(pickAgain());
					await Promise.race([racers[1], freshResolution.reached]);
				}
				return forget.apply(this, args);
			});

			await expect(service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' })).rejects.toThrow(
				'No other bin holds this item.'
			);
			freshResolution?.release();

			for (const racer of racers) {
				expect(await racer).toMatchObject({ code: ApiErrorCode.IDEMPOTENCY_IN_PROGRESS });
			}
			expect(resolveAttempts).toEqual([`${emptied}:PICK_ELSEWHERE`]);
			expect(resolutions).toEqual([]);
			const resolved = await service.resolveException(emptied, { resolution: 'SHORT_PICK' });
			expect(resolved.resolution).toBe('SHORT_PICK');
			expect(resolutions).toEqual([`${emptied}:SHORT_PICK`]);
		}),
		TIMEOUT
	);

	it(
		'asks to try again when a refused choice could not be forgotten, and answers the refusal once it is',
		inRequest(async () => {
			const batch = await sync([operation('floor.pick', { binId: 'BIN-B2', quantity: 1 })]);
			const emptied = batch.results[0].exceptionId;
			actAs(SAM, [SUPERVISE]);
			jest.spyOn(OfflineExceptionService.prototype, 'forgetChoiceIfOpen').mockRejectedValueOnce(
				new Error('the database went away')
			);
			failNextResolution = new ConflictException('No other bin holds this item.');

			await expect(service.resolveException(emptied, { resolution: 'SHORT_PICK' })).rejects.toMatchObject({
				code: ApiErrorCode.IDEMPOTENCY_IN_PROGRESS
			});
			expect(await dataSource.query(`SELECT "resolution", "status" FROM "offline_exception"`)).toEqual([
				{ resolution: 'SHORT_PICK', status: 'OPEN' }
			]);

			failNextResolution = new ConflictException('No other bin holds this item.');
			await expect(service.resolveException(emptied, { resolution: 'SHORT_PICK' })).rejects.toThrow(
				'No other bin holds this item.'
			);
			const resolved = await service.resolveException(emptied, { resolution: 'PICK_ELSEWHERE' });

			expect(resolved.resolution).toBe('PICK_ELSEWHERE');
			expect(resolutions).toEqual([`${emptied}:PICK_ELSEWHERE`]);
		}),
		TIMEOUT
	);

	it(
		'stores a payload with keys every object already has exactly as it was sent',
		inRequest(async () => {
			const payload = JSON.parse('{ "binId": "BIN-A1", "quantity": 1, "toString": "BIN-A1", "valueOf": 2 }');
			const take = operation('floor.pick', { binId: 'BIN-A1', quantity: 1 }, { payload });

			expect(outcomes(await sync([take]))).toEqual(['APPLIED']);

			const stored = await dataSource
				.getRepository(OfflineOperation)
				.findOneByOrFail({ clientOperationId: take.clientOperationId });
			expect(stored.payload).toEqual(payload);
		}),
		TIMEOUT
	);
});
