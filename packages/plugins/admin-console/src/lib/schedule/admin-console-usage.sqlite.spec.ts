/**
 * Whether any tenant uses the console, read on a real SQLite database holding the feature catalogue, the tenants, their
 * organizations and the toggles with the columns the read uses.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AdminConsoleUsage } from './admin-console-usage';

const CONSOLE = 'feature-console';
const OTHER = 'feature-marketplace';
const ACME = 'tenant-acme';
const GLOBEX = 'tenant-globex';
const GLOBEX_WEST = 'organization-globex-west';

describe('AdminConsoleUsage on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;
	let sequence = 0;

	const toggle = async (
		tenantId: string,
		featureId: string,
		isEnabled: boolean,
		extra: { organizationId?: string; deletedAt?: string } = {}
	) => {
		sequence += 1;
		await dataSource.query(
			`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt") VALUES (?, ?, ?, ?, ?, ?)`,
			[
				`toggle-${sequence}`,
				tenantId,
				extra.organizationId ?? null,
				featureId,
				Number(isEnabled),
				extra.deletedAt ?? null
			]
		);
	};

	const usage = () => new AdminConsoleUsage(dataSource);

	beforeEach(async () => {
		dbPath = path.join(
			os.tmpdir(),
			`gauzy-admin-console-usage-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
		);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query('CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)');
		await dataSource.query(
			'CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar NOT NULL, "deletedAt" datetime)'
		);
		await dataSource.query(
			'CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "code" varchar NOT NULL, "deletedAt" datetime)'
		);
		await dataSource.query(
			'CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar, "organizationId" varchar, "featureId" varchar NOT NULL, "isEnabled" boolean NOT NULL DEFAULT (1), "deletedAt" datetime)'
		);
		await dataSource.query(`INSERT INTO "tenant" ("id") VALUES (?), (?)`, [ACME, GLOBEX]);
		await dataSource.query(`INSERT INTO "organization" ("id", "tenantId") VALUES (?, ?)`, [GLOBEX_WEST, GLOBEX]);
		await dataSource.query(
			`INSERT INTO "feature" ("id", "code") VALUES (?, 'FEATURE_ADMIN_CONSOLE'), (?, 'FEATURE_MARKETPLACE')`,
			[CONSOLE, OTHER]
		);
	});

	afterEach(async () => {
		await dataSource.destroy();
		fs.rmSync(dbPath, { force: true });
		jest.restoreAllMocks();
	});

	it('answers off while every tenant has the console toggle off, as the feature seed leaves them', async () => {
		await toggle(ACME, CONSOLE, false);
		await toggle(GLOBEX, CONSOLE, false);
		await toggle(ACME, OTHER, true);

		await expect(usage().refresh()).resolves.toBe(false);
	});

	it('answers off with no toggle at all, the default of the code', async () => {
		await expect(usage().refresh()).resolves.toBe(false);
	});

	it('answers on once a tenant switches the console on, for the tenant or one of its organizations', async () => {
		await toggle(ACME, CONSOLE, false);
		await toggle(GLOBEX, CONSOLE, false);
		const reader = usage();
		await expect(reader.refresh()).resolves.toBe(false);

		await toggle(GLOBEX, CONSOLE, true, { organizationId: GLOBEX_WEST });

		await expect(reader.refresh()).resolves.toBe(true);
		expect(reader.isOn()).toBe(true);
	});

	it('leaves out a deleted toggle and a deleted tenant', async () => {
		await toggle(ACME, CONSOLE, true, { deletedAt: '2026-11-01 00:00:00' });
		await toggle(GLOBEX, CONSOLE, true);
		await dataSource.query(`UPDATE "tenant" SET "deletedAt" = '2026-11-01 00:00:00' WHERE "id" = ?`, [GLOBEX]);

		await expect(usage().refresh()).resolves.toBe(false);
	});

	it('leaves out a toggle of a deleted catalogue row, and one of a deleted organization', async () => {
		await toggle(ACME, CONSOLE, true);
		await toggle(GLOBEX, CONSOLE, true, { organizationId: GLOBEX_WEST });
		await dataSource.query(`UPDATE "feature" SET "deletedAt" = '2026-11-01 00:00:00' WHERE "id" = ?`, [CONSOLE]);
		const reader = usage();

		await expect(reader.refresh()).resolves.toBe(false);

		await dataSource.query(`UPDATE "feature" SET "deletedAt" = NULL WHERE "id" = ?`, [CONSOLE]);
		await dataSource.query(`UPDATE "feature_organization" SET "isEnabled" = 0 WHERE "tenantId" = ?`, [ACME]);
		await dataSource.query(`UPDATE "organization" SET "deletedAt" = '2026-11-01 00:00:00' WHERE "id" = ?`, [
			GLOBEX_WEST
		]);

		await expect(reader.refresh()).resolves.toBe(false);
	});

	it('keeps the last answer while the read fails, and says so once until a read succeeds', async () => {
		const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		await toggle(ACME, CONSOLE, true);
		const reader = usage();
		await reader.refresh();
		const query = jest
			.spyOn(dataSource, 'query')
			.mockRejectedValueOnce(new Error('connection refused'))
			.mockRejectedValueOnce(new Error('connection refused'));

		await expect(reader.refresh()).resolves.toBe(true);
		await expect(reader.refresh()).resolves.toBe(true);
		expect(reader.isOn()).toBe(true);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('stays on'));

		await dataSource.query(`UPDATE "feature_organization" SET "isEnabled" = 0`);
		await expect(reader.refresh()).resolves.toBe(false);

		// A read succeeded, so the next failure is said again.
		query.mockRejectedValueOnce(new Error('connection refused'));
		await expect(reader.refresh()).resolves.toBe(false);
		expect(warn).toHaveBeenCalledTimes(2);
	});

	it('leaves out an organization toggle whose organization belongs to another tenant', async () => {
		// GLOBEX_WEST is Globex's: a toggle of Acme's that names it switches nothing on.
		await toggle(ACME, CONSOLE, true, { organizationId: GLOBEX_WEST });

		await expect(usage().refresh()).resolves.toBe(false);

		await toggle(GLOBEX, CONSOLE, true, { organizationId: GLOBEX_WEST });
		await expect(usage().refresh()).resolves.toBe(true);
	});

	it('names each tenant that uses the console once, and none that does not', async () => {
		await expect(usage().tenantIdsUsingConsole()).resolves.toEqual([]);

		await toggle(ACME, CONSOLE, false);
		await toggle(ACME, OTHER, true);
		await toggle(GLOBEX, CONSOLE, true);
		await toggle(GLOBEX, CONSOLE, true, { organizationId: GLOBEX_WEST });

		await expect(usage().tenantIdsUsingConsole()).resolves.toEqual([GLOBEX]);
	});

	it('leaves out of the tenants a deleted tenant and an organization toggle of another tenant', async () => {
		await toggle(ACME, CONSOLE, true, { organizationId: GLOBEX_WEST });
		await toggle(GLOBEX, CONSOLE, true);
		await dataSource.query(`UPDATE "tenant" SET "deletedAt" = '2026-11-01 00:00:00' WHERE "id" = ?`, [GLOBEX]);

		await expect(usage().tenantIdsUsingConsole()).resolves.toEqual([]);
	});

	it('says whether its answer comes from a read that failed', async () => {
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const reader = usage();
		jest.spyOn(dataSource, 'query').mockRejectedValueOnce(new Error('connection refused'));

		await reader.refresh();
		const failedFirst = reader.lastReadFailed();
		await reader.refresh();

		expect(failedFirst).toBe(true);
		expect(reader.lastReadFailed()).toBe(false);
	});

	it('answers off when the first read fails, before any read succeeded', async () => {
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		await toggle(ACME, CONSOLE, true);
		const reader = usage();
		jest.spyOn(dataSource, 'query').mockRejectedValueOnce(new Error('connection refused'));

		await expect(reader.refresh()).resolves.toBe(false);
		await expect(reader.refresh()).resolves.toBe(true);
	});
});
