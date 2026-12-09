// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../core/entities/internal';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { BadRequestException, ForbiddenException, Logger, NotFoundException, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { CommandBus } from '@nestjs/cqrs';
import { getMetadataStorage } from 'class-validator';
import { DataSource, FindOperator, IsNull, Table } from 'typeorm';
import { PUBLIC_METHOD_METADATA } from '@gauzy/constants';
import { BaseEntityEnum, PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { coreEntities } from '../core/entities';
import { SharedEntity } from '../core/entities/internal';
import { ManagedEmployeeService } from '../employee/managed-employee.service';
import { MikroOrmSharedEntityRepository } from './repository/mikro-orm-shared-entity.repository';
import { TypeOrmSharedEntityRepository } from './repository/type-orm-shared-entity.repository';
import { SharedEntityController } from './shared-entity.controller';
import { SharedEntityService } from './shared-entity.service';
import { CreateSharedEntityDTO, UpdateSharedEntityDTO } from './dto';
import {
	asksForCode,
	hashedLinkToken,
	isHashedLinkToken,
	isLinkOpen,
	ISharedEntityLinkPolicy,
	linkOptionsOf,
	plainLinkToken,
	SHARED_ENTITY_LINK_COLUMNS,
	SHARED_ENTITY_TOKEN_PREFIX,
	withoutLinkColumns
} from './shared-entity.links';

const TENANT = '69000000-0000-4000-8000-00000000000a';
const ORGANIZATION = '69000000-0000-4000-8000-0000000000a1';
const AUTHOR = '69000000-0000-4000-8000-0000000000b1';
const MANAGER = '69000000-0000-4000-8000-0000000000b2';
const MEMBER = '69000000-0000-4000-8000-0000000000b3';
const LINK = '69000000-0000-4000-8000-0000000000c1';
const INVOICE_ID = '69000000-0000-4000-8000-0000000000d1';

/** A token as every link created before carries it: 32 hex characters, stored in clear. */
const LEGACY_TOKEN = '0123456789abcdef0123456789abcdef';

const RULES = { fields: ['invoiceNumber'] };

/** The invoice the links share, as its own table holds it. */
const INVOICE = { id: INVOICE_ID, tenantId: TENANT, organizationId: ORGANIZATION, invoiceNumber: 'INV-0042' };

/** What the public route answers for that invoice, today and after the change. */
const SHARED_INVOICE = { invoiceNumber: 'INV-0042' };

/** The words of the CRUD miss, which a token that was never issued answers. */
const MISS = 'Failed to get shared entity by token: The requested record was not found';

/** A link as stored before the change: no hash, no expiry, never revoked. */
function legacyLink(overrides: Partial<SharedEntity> = {}): SharedEntity {
	return {
		id: LINK,
		tenantId: TENANT,
		organizationId: ORGANIZATION,
		createdByUserId: AUTHOR,
		entity: BaseEntityEnum.Invoice,
		entityId: INVOICE_ID,
		token: LEGACY_TOKEN,
		tokenHash: null,
		shareRules: RULES,
		expiresAt: null,
		revokedAt: null,
		requireCode: false,
		...overrides
	} as SharedEntity;
}

/** Whether a stored row matches a `where` the service built: a plain value, or `IsNull()`. */
function matches(row: SharedEntity, where: Record<string, unknown>): boolean {
	const stored = row as unknown as Record<string, unknown>;
	return Object.entries(where).every(([column, value]) => {
		if (value instanceof FindOperator) {
			const isNullOperator = value.type === 'isNull';
			const isEmpty = stored[column] === null || stored[column] === undefined;
			return isNullOperator && isEmpty;
		}
		return stored[column] === value;
	});
}

/** The fields of the service a test reaches, private ones included. */
interface IServiceInternals {
	dataSource: unknown;
	linkPolicy?: ISharedEntityLinkPolicy;
	recordView(id: string, viewedAt: Date): Promise<void>;
	revokeIfLive(id: string): Promise<void>;
}

/**
 * The service over an in-memory table of links and one invoice, without its constructor: only the methods under test
 * and the base methods they call run, and the base reads and writes go to `rows`.
 */
function linkService(rows: SharedEntity[] = [], policy?: ISharedEntityLinkPolicy) {
	const service = Object.create(SharedEntityService.prototype) as SharedEntityService;
	const internals = service as unknown as IServiceInternals;
	const target = {
		metadata: {
			name: 'Invoice',
			findColumnWithPropertyName: (name: string) => ({ propertyName: name }),
			findColumnWithPropertyPath: (name: string) => ({ propertyName: name }),
			findRelationWithPropertyPath: (): undefined => undefined
		},
		findOne: jest.fn().mockResolvedValue(INVOICE)
	};
	internals.dataSource = { getRepository: jest.fn().mockReturnValue(target) };
	internals.linkPolicy = policy;

	jest.spyOn(service, 'findOneByOptions').mockImplementation(async (options) => {
		const found = rows.find((row) => matches(row, options.where as Record<string, unknown>));
		if (!found) {
			throw new NotFoundException('The requested record was not found');
		}
		return found;
	});
	jest.spyOn(service, 'findOneByIdString').mockImplementation(async (id) => {
		const found = rows.find((row) => row.id === id);
		if (!found) {
			throw new NotFoundException('The requested record was not found');
		}
		return found;
	});
	const views = jest.spyOn(internals, 'recordView').mockResolvedValue(undefined);
	const base = Object.getPrototypeOf(SharedEntityService.prototype);
	const created = jest.spyOn(base, 'create').mockImplementation(async (row: SharedEntity) => {
		rows.push(row);
		return row;
	});
	// An id updates its row; a criterion updates the rows it matches, and none matching is a miss, as the base reads first
	const updated = jest
		.spyOn(base, 'update')
		.mockImplementation(async (criteria: unknown, patch: Partial<SharedEntity>) => {
			if (typeof criteria === 'string') {
				const row = rows.find((it) => it.id === criteria);
				Object.assign(row, patch);
				return row;
			}
			const matching = rows.filter((row) => matches(row, criteria as Record<string, unknown>));
			if (!matching.length) {
				throw new NotFoundException('The requested record was not found');
			}
			for (const row of matching) {
				Object.assign(row, patch);
			}
			return { affected: matching.length };
		});

	return { service, rows, target, views, created, updated };
}

function signedInAs(userId: string, permissions: PermissionsEnum[] = []) {
	jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(userId);
	jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) => permissions.includes(permission));
}

/** A share of the invoice, as a client asks for it. */
const newShare = (options: Record<string, unknown> = {}) => ({
	tenantId: TENANT,
	organizationId: ORGANIZATION,
	entity: BaseEntityEnum.Invoice,
	entityId: INVOICE_ID,
	shareRules: RULES,
	...options
});

/** The error a token answers. */
async function refusalOf(service: SharedEntityService, token: string, code?: string): Promise<NotFoundException> {
	try {
		await service.getSharedEntityByToken(token, code);
	} catch (error) {
		return error as NotFoundException;
	}
	throw new Error('The link opened');
}

/** A row read back, without the two columns a view writes. */
function withoutViewColumns(row: Record<string, unknown>): Record<string, unknown> {
	const copy = { ...row };
	delete copy['viewCount'];
	delete copy['lastViewedAt'];
	return copy;
}

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

describe('shared entity link rules', () => {
	const NOW = new Date('2026-11-29T09:00:00Z');

	it('gives a link created while the feature is on a prefixed token, its SHA-256 and its first twelve characters', () => {
		const { token, tokenHash, tokenPrefix } = hashedLinkToken();

		expect(token).toMatch(new RegExp(`^${SHARED_ENTITY_TOKEN_PREFIX}[A-Za-z0-9_-]{43}$`));
		expect(tokenHash).toBe(sha256(token));
		expect(tokenPrefix).toBe(token.slice(0, 12));
		expect(hashedLinkToken().token).not.toBe(token);
	});

	it('gives a link created while the feature is off its token alone, as every link had before', () => {
		expect(plainLinkToken('0123456789abcdef0123456789abcdef')).toEqual({
			token: '0123456789abcdef0123456789abcdef'
		});
	});

	it('looks a token up by its hash only when it has the shape of a hashed link token', () => {
		const { token, tokenHash } = hashedLinkToken();

		expect(isHashedLinkToken(token)).toBe(true);
		expect(isHashedLinkToken('0123456789abcdef0123456789abcdef')).toBe(false);
		expect(isHashedLinkToken(tokenHash)).toBe(false);
		expect(isHashedLinkToken(`${token}x`)).toBe(false);
		expect(isHashedLinkToken(undefined)).toBe(false);
	});

	it('opens a link that is neither revoked nor past its expiry, and one without expiry for good', () => {
		expect(isLinkOpen({ expiresAt: null, revokedAt: null }, NOW)).toBe(true);
		expect(isLinkOpen({}, new Date(8.64e15))).toBe(true);
		expect(isLinkOpen({ expiresAt: '2026-11-29T09:00:01Z' }, NOW)).toBe(true);
		expect(isLinkOpen({ expiresAt: '2026-11-29T09:00:00Z' }, NOW)).toBe(false);
		expect(isLinkOpen({ expiresAt: 'not a date' }, NOW)).toBe(false);
		expect(isLinkOpen({ revokedAt: '2026-11-28T09:00:00Z' }, NOW)).toBe(false);
	});

	it('asks for a code when the stored flag is set, whether as a boolean or as a stored 1', () => {
		expect(asksForCode({ requireCode: true })).toBe(true);
		expect(asksForCode({ requireCode: 1 })).toBe(true);
		expect(asksForCode({ requireCode: false })).toBe(false);
		expect(asksForCode({ requireCode: null })).toBe(false);
		expect(asksForCode({})).toBe(false);
	});

	it('reads the options of a new link: no expiry and no code unless stated, and an expiry only in the future', () => {
		const share = { entity: BaseEntityEnum.Invoice, entityId: 'invoice-1', shareRules: { fields: [] } };

		expect(linkOptionsOf(share, NOW)).toEqual({ expiresAt: null, requireCode: false, recipientEmailHash: null });
		expect(linkOptionsOf({ ...share, expiresAt: '2026-12-13T09:00:00Z', requireCode: true }, NOW)).toEqual({
			expiresAt: new Date('2026-12-13T09:00:00Z'),
			requireCode: true,
			recipientEmailHash: null
		});
		expect(() => linkOptionsOf({ ...share, expiresAt: '2026-11-28T09:00:00Z' }, NOW)).toThrow(BadRequestException);
		expect(() => linkOptionsOf({ ...share, expiresAt: 'next week' }, NOW)).toThrow(BadRequestException);
	});

	it('drops every link column from an input, and nothing else', () => {
		const input = {
			shareRules: { fields: ['invoiceNumber'] },
			sharedOptions: { note: 'For Acme' },
			tokenHash: 'a'.repeat(64),
			tokenPrefix: 'gzl_forged00',
			tokenEncrypted: 'sealed',
			expiresAt: null as Date | null,
			revokedAt: null as Date | null,
			viewCount: 99,
			lastViewedAt: NOW,
			requireCode: true,
			recipientEmailHash: 'b'.repeat(64)
		};

		expect(withoutLinkColumns(input)).toEqual({
			shareRules: { fields: ['invoiceNumber'] },
			sharedOptions: { note: 'For Acme' }
		});
	});
});

describe('SharedEntityService — public links', () => {
	afterEach(() => {
		jest.useRealTimers();
		jest.restoreAllMocks();
	});

	it('opens a link created before by its token, with the same answer as before, and copies it for its author and managers', async () => {
		const { service, rows } = linkService([legacyLink()]);

		const shared = await service.getSharedEntityByToken(LEGACY_TOKEN);

		expect(shared).toEqual(SHARED_INVOICE);
		expect(service.findOneByOptions).toHaveBeenCalledWith({ where: { token: LEGACY_TOKEN, tokenHash: IsNull() } });
		expect(rows[0].tokenHash).toBeNull();
		signedInAs(AUTHOR);
		expect(service.withTokenForManager(rows[0]).token).toBe(LEGACY_TOKEN);
		signedInAs(MANAGER, [PermissionsEnum.ALL_ORG_EDIT]);
		expect(service.withTokenForManager(rows[0]).token).toBe(LEGACY_TOKEN);
		signedInAs(MEMBER, [PermissionsEnum.ALL_ORG_VIEW]);
		expect(service.withTokenForManager(rows[0])).not.toHaveProperty('token');
	});

	it('creates a link as before when nothing new is set and no policy is bound: a token in clear, no hash, no expiry', async () => {
		const { service, rows } = linkService();

		await service.create(newShare());

		expect(rows).toHaveLength(1);
		expect(rows[0].token).toMatch(/^[0-9a-f]{32}$/);
		expect(rows[0].tokenHash).toBeUndefined();
		expect(rows[0].tokenPrefix).toBeUndefined();
		expect(rows[0].expiresAt).toBeNull();
		expect(rows[0].requireCode).toBe(false);
		expect(await service.getSharedEntityByToken(rows[0].token)).toEqual(SHARED_INVOICE);
	});

	it('keeps a new link without expiry open for good', async () => {
		const { service, rows } = linkService();
		await service.create(newShare());

		jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
		jest.setSystemTime(new Date('2126-11-29T09:00:00Z'));

		expect(await service.getSharedEntityByToken(rows[0].token)).toEqual(SHARED_INVOICE);
	});

	it('stores the hash beside the kept token of a link created while the feature is on, and opens it only by its token', async () => {
		const hashesNewLinks = jest.fn().mockResolvedValue(true);
		const { service, rows } = linkService([], { hashesNewLinks });

		await service.create(newShare());

		const [link] = rows;
		expect(hashesNewLinks).toHaveBeenCalledWith({
			tenantId: TENANT,
			organizationId: ORGANIZATION,
			entity: BaseEntityEnum.Invoice,
			entityId: INVOICE_ID
		});
		expect(link.token).toMatch(new RegExp(`^${SHARED_ENTITY_TOKEN_PREFIX}[A-Za-z0-9_-]{43}$`));
		expect(link.tokenHash).toBe(sha256(link.token));
		expect(link.tokenPrefix).toBe(link.token.slice(0, 12));

		expect(await service.getSharedEntityByToken(link.token)).toEqual(SHARED_INVOICE);
		expect(service.findOneByOptions).toHaveBeenLastCalledWith({ where: { tokenHash: link.tokenHash } });
		for (const guess of [link.tokenHash, link.tokenPrefix, `${link.token}x`]) {
			expect((await refusalOf(service, guess)).message).toBe(MISS);
		}
		signedInAs(AUTHOR);
		link.createdByUserId = AUTHOR;
		expect(service.withTokenForManager(link).token).toBe(link.token);
	});

	it('never opens a hashed row through the lookup by token', async () => {
		const hashedRow = legacyLink({ tokenHash: sha256(LEGACY_TOKEN) });
		const { service } = linkService([hashedRow]);

		expect((await refusalOf(service, LEGACY_TOKEN)).message).toBe(MISS);
	});

	it('answers a revoked link as a token that was never issued', async () => {
		const { service } = linkService([legacyLink({ revokedAt: new Date('2026-11-28T09:00:00Z') })]);

		const revoked = await refusalOf(service, LEGACY_TOKEN);
		const neverIssued = await refusalOf(service, 'ffffffffffffffffffffffffffffffff');

		expect(revoked).toBeInstanceOf(NotFoundException);
		expect(revoked.message).toBe(neverIssued.message);
		expect(revoked.getResponse()).toEqual(neverIssued.getResponse());
	});

	it('lets the author revoke a link, once, and refuses anyone else', async () => {
		const { service, rows, updated } = linkService([legacyLink()]);

		signedInAs(MEMBER);
		await expect(service.revoke(LINK)).rejects.toBeInstanceOf(ForbiddenException);
		expect(updated).not.toHaveBeenCalled();

		signedInAs(AUTHOR);
		const revoked = await service.revoke(LINK);
		const revokedAt = rows[0].revokedAt;
		await service.revoke(LINK);

		expect(revoked.revokedAt).toBeInstanceOf(Date);
		expect(updated).toHaveBeenCalledTimes(1);
		expect(updated).toHaveBeenCalledWith({ id: LINK, revokedAt: IsNull() }, { revokedAt: revokedAt });
		expect((await refusalOf(service, LEGACY_TOKEN)).message).toBe(MISS);
	});

	it('keeps the time of a revocation that lands between its read and its write', async () => {
		const stored = legacyLink();
		const firstRevocation = new Date('2026-11-29T09:00:00Z');
		const { service, rows } = linkService([stored]);
		signedInAs(AUTHOR);
		const reads = jest.spyOn(service, 'findOneByIdString');
		reads.mockImplementationOnce(async () => ({ ...stored }) as SharedEntity);
		reads.mockImplementationOnce(async () => {
			const seenLive = { ...stored } as SharedEntity;
			stored.revokedAt = firstRevocation;
			return seenLive;
		});

		const revoked = await service.revoke(LINK);

		expect(rows[0].revokedAt).toBe(firstRevocation);
		expect(revoked.revokedAt).toBe(firstRevocation);
	});

	it('answers a link past its expiry as a token that was never issued, and opens it before', async () => {
		const { service } = linkService([legacyLink({ expiresAt: new Date('2026-12-01T00:00:00Z') })]);
		jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });

		jest.setSystemTime(new Date('2026-11-30T23:59:00Z'));
		expect(await service.getSharedEntityByToken(LEGACY_TOKEN)).toEqual(SHARED_INVOICE);

		jest.setSystemTime(new Date('2026-12-01T00:00:00Z'));
		expect((await refusalOf(service, LEGACY_TOKEN)).message).toBe(MISS);
	});

	it('stores an expiry in the future, and refuses one that is not', async () => {
		const { service, rows } = linkService();

		await service.create(newShare({ expiresAt: '2126-01-01T00:00:00.000Z' }));
		expect(rows[0].expiresAt).toEqual(new Date('2126-01-01T00:00:00.000Z'));

		await expect(service.create(newShare({ expiresAt: '2020-01-01T00:00:00.000Z' }))).rejects.toBeInstanceOf(
			BadRequestException
		);
		await expect(service.create(newShare({ expiresAt: 'next week' }))).rejects.toBeInstanceOf(BadRequestException);
		expect(rows).toHaveLength(1);
	});

	it('opens a link that asks for a code only once the bound policy accepts the code the visitor gave', async () => {
		const acceptsCode = jest.fn(async (_visit: unknown, code: string | undefined) => code === '424242');
		const link = legacyLink({ requireCode: true });

		const unbound = linkService([link]);
		expect((await refusalOf(unbound.service, LEGACY_TOKEN, '424242')).message).toBe(MISS);
		jest.restoreAllMocks();

		const { service } = linkService([link], { acceptsCode });
		expect((await refusalOf(service, LEGACY_TOKEN)).message).toBe(MISS);
		expect((await refusalOf(service, LEGACY_TOKEN, '000000')).message).toBe(MISS);
		expect(await service.getSharedEntityByToken(LEGACY_TOKEN, '424242')).toEqual(SHARED_INVOICE);
		expect(acceptsCode).toHaveBeenLastCalledWith(
			{
				id: LINK,
				tenantId: TENANT,
				organizationId: ORGANIZATION,
				entity: BaseEntityEnum.Invoice,
				entityId: INVOICE_ID
			},
			'424242'
		);
	});

	it.each(['code store offline at 10.0.0.7', 'Rejected code 424242'])(
		'answers a code check that fails (%s) as a token that was never issued, and logs neither its text nor the code',
		async (failure) => {
			const acceptsCode = jest.fn().mockRejectedValue(new Error(failure));
			const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
			const { service, views } = linkService([legacyLink({ requireCode: true })], { acceptsCode });

			const refusal = await refusalOf(service, LEGACY_TOKEN, '424242');

			expect(refusal.message).toBe(MISS);
			expect(views).not.toHaveBeenCalled();
			expect(warn).toHaveBeenCalledTimes(1);
			const logged = warn.mock.calls[0].map((argument) => String(argument)).join(' ');
			expect(logged).toContain(LINK);
			expect(logged).not.toContain('424242');
			expect(logged).not.toContain(failure);
		}
	);

	it('refuses to create a link that asks for a code while nothing can check one', async () => {
		const { service, rows } = linkService();

		await expect(service.create(newShare({ requireCode: true }))).rejects.toBeInstanceOf(BadRequestException);
		expect(rows).toEqual([]);
	});

	it('counts each opening, and a count that fails does not keep the visitor from the record', async () => {
		const { service, views } = linkService([legacyLink()]);

		await service.getSharedEntityByToken(LEGACY_TOKEN);
		expect(views).toHaveBeenCalledWith(LINK, expect.any(Date));

		views.mockRejectedValueOnce(new Error('database is locked'));
		expect(await service.getSharedEntityByToken(LEGACY_TOKEN)).toEqual(SHARED_INVOICE);
	});

	it('counts no opening of a link that does not open', async () => {
		const { service, views } = linkService([legacyLink({ revokedAt: new Date() })]);

		await refusalOf(service, LEGACY_TOKEN);

		expect(views).not.toHaveBeenCalled();
	});

	it('writes no link column from the create or the update input', async () => {
		const { service, rows, updated } = linkService();
		const forged = {
			tokenHash: 'a'.repeat(64),
			tokenPrefix: 'gzl_forged00',
			tokenEncrypted: 'sealed',
			revokedAt: null as Date | null,
			viewCount: 99,
			lastViewedAt: new Date('2026-01-01T00:00:00Z')
		};

		await service.create(newShare(forged));
		const [link] = rows;
		expect(link.tokenHash).toBeUndefined();
		expect(link.tokenPrefix).toBeUndefined();
		expect(link.tokenEncrypted).toBeUndefined();
		expect(link.viewCount).toBeUndefined();
		expect(link.lastViewedAt).toBeUndefined();

		link.id = LINK;
		link.createdByUserId = AUTHOR;
		signedInAs(AUTHOR);
		await service.update(LINK, { ...forged, revokedAt: new Date(), expiresAt: null, isActive: false } as never);

		expect(updated).toHaveBeenCalledWith(LINK, { isActive: false });
	});

	it('hands no hash to a member who does not manage the share', () => {
		const { service } = linkService();
		const link = legacyLink({
			tokenHash: 'a'.repeat(64),
			tokenEncrypted: 'sealed',
			recipientEmailHash: 'b'.repeat(64)
		});

		signedInAs(MEMBER);
		const seen = service.withTokenForManager(link);

		expect(seen).not.toHaveProperty('tokenHash');
		expect(seen).not.toHaveProperty('tokenEncrypted');
		expect(seen).not.toHaveProperty('recipientEmailHash');
		expect(seen).toEqual(expect.objectContaining({ id: LINK, entity: BaseEntityEnum.Invoice }));
	});
});

describe('the create and update bodies of the share routes', () => {
	/** The members the routes' validation keeps: `whitelist` drops every member no validator names. */
	const keptBy = (dto: typeof CreateSharedEntityDTO | typeof UpdateSharedEntityDTO): Set<string> => {
		const validations = getMetadataStorage().getTargetValidationMetadatas(dto, '', true, false);
		return new Set(validations.map((validation) => validation.propertyName));
	};

	it('keeps an expiry on create, and drops every other link column a client sends on create or update', () => {
		const created = keptBy(CreateSharedEntityDTO);
		const updated = keptBy(UpdateSharedEntityDTO);

		expect(created.has('expiresAt')).toBe(true);
		expect(created.has('shareRules')).toBe(true);
		for (const column of SHARED_ENTITY_LINK_COLUMNS) {
			const keptOnCreate = column !== 'expiresAt' && created.has(column);
			expect({ column, keptOnCreate, keptOnUpdate: updated.has(column) }).toEqual({
				column,
				keptOnCreate: false,
				keptOnUpdate: false
			});
		}
	});
});

describe('SharedEntityService — the view count on SQLite', () => {
	const TIMEOUT = 5 * 60 * 1000;
	let dataSource: DataSource;
	let dbPath: string;

	beforeAll(async () => {
		dbPath = path.join(os.tmpdir(), `gauzy-shared-entity-links-${process.pid}-${Date.now()}.sqlite3`);
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: dbPath,
			entities: coreEntities,
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		const queryRunner = dataSource.createQueryRunner();
		try {
			await queryRunner.createTable(Table.create(dataSource.getMetadata(SharedEntity), dataSource.driver));
		} finally {
			await queryRunner.release();
		}
	}, TIMEOUT);

	afterAll(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	afterEach(() => jest.restoreAllMocks());

	it('keeps the latest view time when an earlier view writes last, and counts both views', async () => {
		const id = '69000000-0000-4000-8000-0000000000c2';
		await dataSource.query(
			`INSERT INTO "shared_entity" ("id", "tenantId", "entity", "entityId", "token", "shareRules", "viewCount") VALUES (?, ?, 'Invoice', ?, 'fedcba9876543210fedcba9876543210', '{"fields":[]}', 0)`,
			[id, TENANT, INVOICE_ID]
		);
		const service = Object.create(SharedEntityService.prototype) as SharedEntityService;
		const internals = service as unknown as IServiceInternals;
		internals.dataSource = dataSource;

		await internals.recordView(id, new Date('2026-11-29T09:01:00Z'));
		await internals.recordView(id, new Date('2026-11-29T09:00:00Z'));

		const [after] = await dataSource.query(
			`SELECT "viewCount", "lastViewedAt" FROM "shared_entity" WHERE "id" = ?`,
			[id]
		);
		expect(after.viewCount).toBe(2);
		expect(new Date(`${after.lastViewedAt}Z`).toISOString()).toBe('2026-11-29T09:01:00.000Z');
	});

	it('writes the count and the time of the last view, and nothing else of the row', async () => {
		await dataSource.query(
			`INSERT INTO "shared_entity" ("id", "createdAt", "updatedAt", "updatedByUserId", "tenantId", "organizationId", "entity", "entityId", "token", "shareRules", "viewCount") VALUES (?, '2026-01-01 08:00:00', '2026-01-01 08:00:00', ?, ?, ?, 'Invoice', ?, ?, '{"fields":["invoiceNumber"]}', NULL)`,
			[LINK, AUTHOR, TENANT, ORGANIZATION, INVOICE_ID, LEGACY_TOKEN]
		);
		const [before] = await dataSource.query(`SELECT * FROM "shared_entity" WHERE "id" = ?`, [LINK]);
		const service = Object.create(SharedEntityService.prototype) as SharedEntityService;
		const internals = service as unknown as IServiceInternals;
		internals.dataSource = dataSource;
		signedInAs(MEMBER);

		await internals.recordView(LINK, new Date('2026-11-29T09:00:00Z'));
		await internals.recordView(LINK, new Date('2026-11-29T09:05:00Z'));

		const [after] = await dataSource.query(`SELECT * FROM "shared_entity" WHERE "id" = ?`, [LINK]);
		expect(after.viewCount).toBe(2);
		expect(new Date(`${after.lastViewedAt}Z`).toISOString()).toBe('2026-11-29T09:05:00.000Z');
		const untouched = withoutViewColumns(after);
		expect(untouched).toEqual(withoutViewColumns(before));
		expect(untouched.updatedAt).toBe('2026-01-01 08:00:00');
		expect(untouched.updatedByUserId).toBe(AUTHOR);
	});

	it('writes a revocation only on a link not revoked yet, through the real repository', async () => {
		const live = '69000000-0000-4000-8000-0000000000c3';
		const alreadyRevoked = '69000000-0000-4000-8000-0000000000c4';
		const insertLink = (id: string, token: string, revokedAt: string | null) =>
			dataSource.query(
				`INSERT INTO "shared_entity" ("id", "tenantId", "entity", "entityId", "token", "shareRules", "revokedAt") VALUES (?, ?, 'Invoice', ?, ?, '{"fields":[]}', ?)`,
				[id, TENANT, INVOICE_ID, token, revokedAt]
			);
		await insertLink(live, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', null);
		await insertLink(alreadyRevoked, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', '2026-11-29 09:00:00.000');
		const service = new SharedEntityService(
			dataSource,
			new TypeOrmSharedEntityRepository(dataSource.getRepository(SharedEntity)),
			{} as unknown as MikroOrmSharedEntityRepository,
			{} as unknown as ManagedEmployeeService
		);
		const internals = service as unknown as IServiceInternals;

		await internals.revokeIfLive(live);
		await internals.revokeIfLive(alreadyRevoked);

		const rows = await dataSource.query(
			`SELECT "id", "revokedAt" FROM "shared_entity" WHERE "id" IN (?, ?) ORDER BY "id"`,
			[live, alreadyRevoked]
		);
		expect(rows[0].revokedAt).not.toBeNull();
		expect(rows[1].revokedAt).toBe('2026-11-29 09:00:00.000');
	});
});

describe('SharedEntityController — revoking a link', () => {
	it('serves PUT /shared-entities/:id/revoke to signed-in callers only, through the service', async () => {
		const handler = SharedEntityController.prototype.revoke;
		const revoke = jest.fn().mockResolvedValue({ id: LINK });
		const controller = new SharedEntityController(
			{ revoke } as unknown as SharedEntityService,
			{} as unknown as CommandBus
		);

		expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(':id/revoke');
		expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.PUT);
		expect(Reflect.getMetadata(PUBLIC_METHOD_METADATA, handler)).toBeUndefined();
		expect(await controller.revoke(LINK)).toEqual({ id: LINK });
		expect(revoke).toHaveBeenCalledWith(LINK);
	});
});
