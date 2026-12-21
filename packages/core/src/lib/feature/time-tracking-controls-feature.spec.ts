/**
 * `uuid` ships ESM only, which Jest does not transform out of `node_modules`: a counter keeps the ids unique and the
 * module graph CommonJS, as `feature-flag-resolution.spec.ts` does.
 */
jest.mock('uuid', () => {
	let counter = 0;
	return { v4: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}` };
});

/**
 * The defaults under test are the code's own: a flag set where the tests run must not change them. It is unset before
 * anything below loads the configuration, and given back after the file.
 */
const flagWhereTestsRun = process.env.FEATURE_TIME_TRACKING_CONTROLS;
delete process.env.FEATURE_TIME_TRACKING_CONTROLS;
afterAll(() => {
	if (flagWhereTestsRun !== undefined) {
		process.env.FEATURE_TIME_TRACKING_CONTROLS = flagWhereTestsRun;
	}
});

/** Loaded first, as the other feature specs do: the feature graph re-enters the entity graph. */
import '../core/entities/internal';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ExecutionContext, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DataSource, QueryRunner } from 'typeorm';
import { FeatureFlag } from '@gauzy/common';
import { gauzyToggleFeatures } from '@gauzy/config';
import { FeatureEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import {
	SeedTimeTrackingControlsFeature1791000094900,
	TIME_TRACKING_CONTROLS_FEATURE_ROW
} from '../database/migrations/1791000094900-SeedTimeTrackingControlsFeature';
import { FeatureFlagGuard } from '../shared/guards/feature-flag.guard';
import { DEFAULT_FEATURES } from './default-features';
import { isFeatureEnabledByDefault } from './feature-default-state';
import { FeatureService } from './feature.service';

/**
 * The time tracking controls feature starts off: for the deployment unless it sets the flag, for every tenant
 * until it switches the feature on, and its routes answer 404 while it is off.
 */
const CODE = FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS;
const FEATURE_ID = 'feature-time-tracking-controls';
const TENANT = 'tenant-1';
const ORGANIZATION = 'organization-1';

describe('the time tracking controls feature', () => {
	describe('deployment configuration', () => {
		const configuredWith = (value: string | undefined): boolean => {
			const previous = process.env.FEATURE_TIME_TRACKING_CONTROLS;
			if (value === undefined) {
				delete process.env.FEATURE_TIME_TRACKING_CONTROLS;
			} else {
				process.env.FEATURE_TIME_TRACKING_CONTROLS = value;
			}
			try {
				let configured: boolean;
				jest.isolateModules(() => {
					configured = require('@gauzy/config').gauzyToggleFeatures[CODE];
				});
				return configured;
			} finally {
				if (previous === undefined) {
					delete process.env.FEATURE_TIME_TRACKING_CONTROLS;
				} else {
					process.env.FEATURE_TIME_TRACKING_CONTROLS = previous;
				}
			}
		};

		it('is off unless the deployment sets exactly true', () => {
			expect(configuredWith(undefined)).toBe(false);
			expect(configuredWith('false')).toBe(false);
			expect(configuredWith('1')).toBe(false);
			expect(configuredWith('true')).toBe(true);
		});

		it('is off in the catalogue and for a scope that never switched it', () => {
			const entry = DEFAULT_FEATURES.find((feature) => feature.code === CODE);

			expect(gauzyToggleFeatures[CODE]).toBe(false);
			expect(entry).toMatchObject({ isEnabled: false });
			expect(isFeatureEnabledByDefault(CODE)).toBe(false);
		});

		it('seeds the same catalogue row as the fresh-install seed writes', () => {
			const { name, code, description, image, link, status, icon } = DEFAULT_FEATURES.find(
				(feature) => feature.code === CODE
			);

			expect({ name, code, description, image, link, status, icon }).toEqual(TIME_TRACKING_CONTROLS_FEATURE_ROW);
		});
	});

	describe('a route behind the flag', () => {
		class ControlsController {
			@FeatureFlag(CODE)
			update() {
				return 'updated';
			}
		}

		type Toggle = { tenantId: string; organizationId: string | null; featureId: string; isEnabled: boolean };

		/** The guard over the real feature service, reading a catalogue of this one row and the toggles given. */
		const guardOver = (toggles: Toggle[]) => {
			const catalogue = {
				findOneBy: jest.fn(async ({ code }) => (code === CODE ? { id: FEATURE_ID, code } : null))
			};
			const switchboard = {
				find: jest.fn(async ({ where }) =>
					toggles.filter((it) => it.tenantId === where.tenantId && it.featureId === where.featureId)
				)
			};
			const service = new FeatureService(catalogue as any, {} as any, switchboard as any, {} as any);
			const entries = new Map<string, boolean>();
			const cache = {
				get: jest.fn(async (key: string) => entries.get(key)),
				set: jest.fn(async (key: string, value: boolean) => void entries.set(key, value))
			};
			return new FeatureFlagGuard(cache as never, new Reflector(), service);
		};

		const request = {
			getHandler: () => ControlsController.prototype.update,
			getClass: () => ControlsController,
			getType: () => 'http',
			switchToHttp: () => ({ getRequest: () => ({ method: 'PUT', url: '/organization/controls' }) })
		} as unknown as ExecutionContext;

		beforeEach(() => {
			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
			jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORGANIZATION);
		});

		afterEach(() => jest.restoreAllMocks());

		it('answers 404 for a tenant that has not switched the feature on', async () => {
			const refusal = await guardOver([])
				.canActivate(request)
				.catch((thrown) => thrown);

			expect(refusal).toBeInstanceOf(NotFoundException);
		});

		it('lets the request through once the tenant switched it on', async () => {
			const toggles = [{ tenantId: TENANT, organizationId: null, featureId: FEATURE_ID, isEnabled: true }];

			await expect(guardOver(toggles).canActivate(request)).resolves.toBe(true);
		});

		it('answers 404 for an organization that switched it off in a tenant that has it on', async () => {
			const toggles = [
				{ tenantId: TENANT, organizationId: null, featureId: FEATURE_ID, isEnabled: true },
				{ tenantId: TENANT, organizationId: ORGANIZATION, featureId: FEATURE_ID, isEnabled: false }
			];

			const refusal = await guardOver(toggles)
				.canActivate(request)
				.catch((thrown) => thrown);

			expect(refusal).toBeInstanceOf(NotFoundException);
		});
	});
});

describe('the time tracking controls feature seed on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeEach(async () => {
		dbPath = path.join(os.tmpdir(), `gauzy-ttc-feature-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query(
			`CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL,
			"code" varchar NOT NULL, "description" varchar, "image" varchar, "link" varchar, "status" varchar, "icon" varchar,
			"isActive" boolean DEFAULT (1), "createdAt" datetime NOT NULL DEFAULT (datetime('now')))`
		);
		await dataSource.query(
			`CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "featureId" varchar NOT NULL,
			"tenantId" varchar, "organizationId" varchar, "isEnabled" boolean NOT NULL DEFAULT (1),
			"deletedAt" datetime)`
		);
		await dataSource.query(`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)`);
		await dataSource.query(
			`INSERT INTO "tenant" ("id", "deletedAt")
			VALUES (?, NULL), ('tenant-2', NULL), ('tenant-gone', datetime('now'))`,
			[TENANT]
		);
		await dataSource.query(`INSERT INTO "feature" ("id", "name", "code") VALUES ('chat', 'Chat', 'FEATURE_CHAT')`);
		await dataSource.query(
			`INSERT INTO "feature_organization" ("id", "featureId", "tenantId") VALUES ('chat-toggle', 'chat', ?)`,
			[TENANT]
		);
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	const run = async (direction: 'up' | 'down', migration = new SeedTimeTrackingControlsFeature1791000094900()) => {
		const queryRunner = dataSource.createQueryRunner();
		try {
			await migration[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	};

	const rows = (code: string) => dataSource.query(`SELECT * FROM "feature" WHERE "code" = ?`, [code]);
	const toggles = (featureId: string) =>
		dataSource.query(
			`SELECT "tenantId", "organizationId", "isEnabled" FROM "feature_organization" WHERE "featureId" = ?
			ORDER BY "tenantId"`,
			[featureId]
		);

	it('adds the catalogue row, and switches it off for every live tenant, as the page then shows it', async () => {
		await run('up');

		const [row] = await rows(CODE);
		expect(row).toMatchObject(TIME_TRACKING_CONTROLS_FEATURE_ROW);
		expect(await toggles(row.id)).toEqual([
			{ tenantId: TENANT, organizationId: null, isEnabled: 0 },
			{ tenantId: 'tenant-2', organizationId: null, isEnabled: 0 }
		]);
	});

	it('adds it once when run twice, and leaves a toggle a tenant set as it is', async () => {
		await run('up');
		const [{ id }] = await rows(CODE);
		await dataSource.query(
			`UPDATE "feature_organization" SET "isEnabled" = 1 WHERE "featureId" = ? AND "tenantId" = ?`,
			[id, TENANT]
		);

		await run('up');

		expect(await rows(CODE)).toHaveLength(1);
		expect(await toggles(id)).toEqual([
			{ tenantId: TENANT, organizationId: null, isEnabled: 1 },
			{ tenantId: 'tenant-2', organizationId: null, isEnabled: 0 }
		]);
	});

	it('writes no toggle where the deployment has the feature on by default', async () => {
		process.env.FEATURE_TIME_TRACKING_CONTROLS = 'true';
		let migration: SeedTimeTrackingControlsFeature1791000094900;
		try {
			jest.isolateModules(() => {
				const {
					SeedTimeTrackingControlsFeature1791000094900: Seed
				} = require('../database/migrations/1791000094900-SeedTimeTrackingControlsFeature');
				migration = new Seed();
			});
		} finally {
			delete process.env.FEATURE_TIME_TRACKING_CONTROLS;
		}

		await run('up', migration);

		const [row] = await rows(CODE);
		expect(row).toMatchObject(TIME_TRACKING_CONTROLS_FEATURE_ROW);
		expect(await toggles(row.id)).toEqual([]);
	});

	it('removes the row and the toggles on it, and leaves the other features alone', async () => {
		await run('up');
		const [{ id }] = await rows(CODE);
		await dataSource.query(
			`INSERT INTO "feature_organization" ("id", "featureId", "tenantId", "organizationId")
			VALUES ('controls-toggle', ?, ?, 'organization-1')`,
			[id, TENANT]
		);

		await run('down');

		expect(await rows(CODE)).toEqual([]);
		expect(await dataSource.query(`SELECT "id" FROM "feature_organization"`)).toEqual([{ id: 'chat-toggle' }]);
		expect(await rows('FEATURE_CHAT')).toHaveLength(1);
	});

	it('leaves a database without the catalogue alone', async () => {
		await dataSource.query(`DROP TABLE "feature_organization"`);
		await dataSource.query(`DROP TABLE "feature"`);
		await dataSource.query(`DROP TABLE "tenant"`);

		await run('up');
		await run('down');

		expect(await dataSource.query(`SELECT name FROM sqlite_master WHERE type = 'table'`)).toEqual([]);
	});
});

describe('the time tracking controls feature seed on PostgreSQL, by its statements', () => {
	it('takes the core lock and writes with positional parameters', async () => {
		const queries: Array<[string, unknown[]]> = [];
		const queryRunner = {
			connection: { options: { type: 'postgres' } },
			hasTable: async () => true,
			query: async (sql: string, parameters: unknown[] = []) => {
				queries.push([sql, parameters]);
				return [];
			}
		} as unknown as QueryRunner;

		await new SeedTimeTrackingControlsFeature1791000094900().up(queryRunner);

		expect(queries[0]).toEqual(['SELECT pg_advisory_xact_lock(hashtext($1))', ['gauzy-core:migrations']]);
		expect(queries[1]).toEqual(['SELECT "id" FROM "feature" WHERE "code" = $1', [CODE]]);
		expect(queries[2][0]).toBe(
			'INSERT INTO "feature" ("id", "name", "code", "description", "image", "link", "status", "icon") ' +
				'VALUES ($1, $2, $3, $4, $5, $6, $7, $8)'
		);
		expect(queries[2][1].slice(1)).toEqual([
			TIME_TRACKING_CONTROLS_FEATURE_ROW.name,
			CODE,
			TIME_TRACKING_CONTROLS_FEATURE_ROW.description,
			TIME_TRACKING_CONTROLS_FEATURE_ROW.image,
			TIME_TRACKING_CONTROLS_FEATURE_ROW.link,
			TIME_TRACKING_CONTROLS_FEATURE_ROW.status,
			TIME_TRACKING_CONTROLS_FEATURE_ROW.icon
		]);
		const featureId = queries[2][1][0];
		expect(queries[3]).toEqual([
			'SELECT "t"."id" AS "tenantId" FROM "tenant" "t" WHERE "t"."deletedAt" IS NULL AND NOT EXISTS (' +
				'SELECT 1 FROM "feature_organization" "fo" WHERE "fo"."featureId" = $1 AND "fo"."tenantId" = "t"."id"' +
				' AND "fo"."organizationId" IS NULL AND "fo"."deletedAt" IS NULL)',
			[featureId]
		]);
	});
});
