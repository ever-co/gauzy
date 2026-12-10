// cspell:ignore josé
jest.mock('../core/context', () => ({ RequestContext: { currentRequest: () => null } }));
/** The storage provider `deleteStoredFiles` deletes through, replaced by a case that is about it. */
const mockStorageProvider: { deleteFile: jest.Mock; deleteFileOrFail: jest.Mock } = {
	deleteFile: jest.fn(),
	deleteFileOrFail: jest.fn()
};
jest.mock('../core/file-storage', () => ({
	FileStorage: class {
		getProvider() {
			return mockStorageProvider;
		}
	}
}));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import {
	collectStoredFiles,
	deleteRowsAddressedTo,
	deleteStoredFiles,
	deleteUnusedRows,
	isKeyOfTenant,
	onlyFilesOfTenant
} from './account-deletion-files';

const TENANT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

describe('isKeyOfTenant: only keys under the owning tenant are deleted', () => {
	it.each([
		`screenshots/2026/10/27/${TENANT}/33333333-3333-4333-8333-333333333333/shot.png`,
		`camshots/2026/10/27/${TENANT}/emp/cam.jpg`,
		`uploads/image_assets/${TENANT}/avatar.png`,
		`documents/${TENANT}/org/doc.pdf`,
		`inbox/${TENANT}/attachments/row/0-abc`,
		`uploads\\image_assets\\${TENANT}\\avatar.png`
	])('keeps %s', (key) => {
		expect(isKeyOfTenant(key, TENANT)).toBe(true);
	});

	it.each([
		// Another tenant's file, written into this tenant's image_asset by a client (POST /image-assets takes any url).
		`screenshots/2026/10/27/${OTHER}/emp/shot.png`,
		`documents/${OTHER}/org/doc.pdf`,
		// The tenant id inside a segment is not a directory of the tenant.
		`uploads/image_assets/x${TENANT}/a.png`,
		`uploads/image_assets/${TENANT}.png`,
		// Seeded or shared files outside any tenant directory.
		'ever-icons/open.svg',
		'',
		// Path traversal: the local provider normalizes the path to another tenant's file.
		'uploads/image_assets//..//avatar.png',
		`uploads/image_assets/${TENANT}/../../x/${OTHER}/f.png`,
		`uploads/image_assets/./${TENANT}/a.png`,
		// The tenant id where that kind of key does not put it.
		`documents/org/${TENANT}/doc.pdf`,
		`screenshots/${TENANT}/emp/shot.png`,
		`unknown/${TENANT}/file`
	])('leaves %p in storage', (key) => {
		expect(isKeyOfTenant(key, TENANT)).toBe(false);
	});

	it('keeps nothing without a tenant', () => {
		expect(isKeyOfTenant(`uploads/image_assets/${TENANT}/a.png`, null)).toBe(false);
	});

	it('filters a list down to the tenant’s own keys', () => {
		const own = { table: 'image_asset', key: `uploads/image_assets/${TENANT}/a.png` };
		const forged = { table: 'image_asset', key: `screenshots/2026/10/27/${OTHER}/emp/shot.png` };
		expect(onlyFilesOfTenant([own, forged], TENANT)).toEqual([own]);
	});
});

describe('deleteUnusedRows with a referencing table the database lacks', () => {
	it('skips that table and still deletes the unused row (it used to throw on the skipped result)', async () => {
		const referencing = (tablePath: string) => ({
			tablePath,
			tableType: 'regular',
			foreignKeys: [{ columnNames: ['contactId'], referencedTablePath: 'contact' }],
			columns: [{ databaseName: 'contactId', isNullable: true }]
		});
		const query = jest.fn(async (sql: string) => {
			if (sql.includes('information_schema')) {
				return [
					{ t: 'employee', c: 'contactId' },
					{ t: 'contact', c: 'id' }
				]; // no plugin_table
			}
			return [];
		});
		const manager = {
			query,
			connection: {
				entityMetadatas: [referencing('employee'), referencing('plugin_table')],
				driver: { options: { type: 'postgres' }, escape: (name: string) => `"${name}"` }
			}
		} as any;

		await expect(deleteUnusedRows(manager, 'contact', ['c1'])).resolves.toBe(1);
		expect(query).toHaveBeenCalledWith('DELETE FROM "contact" WHERE "id" = $1', ['c1']);
		expect(query.mock.calls.some(([sql]) => String(sql).includes('plugin_table'))).toBe(false);
	});
});

describe('collectStoredFiles for a factory reset', () => {
	it('takes every screenshot of the organizations (the reset deletes them itself), other captures only with a time slot', async () => {
		const capture = (tablePath: string, keys: string[]) => ({
			tablePath,
			tableType: 'regular',
			foreignKeys: [],
			columns: ['tenantId', 'organizationId', 'timeSlotId', 'storageProvider', ...keys].map((databaseName) => ({
				databaseName
			}))
		});
		const metadata = [capture('screenshot', ['file', 'thumb']), capture('camshots', ['fileKey', 'thumbKey'])];
		const query = jest.fn(async (sql: string) =>
			sql.includes('information_schema')
				? metadata.flatMap((m) => m.columns.map((c) => ({ t: m.tablePath, c: c.databaseName })))
				: []
		);
		const manager = {
			query,
			connection: {
				entityMetadatas: metadata,
				driver: { options: { type: 'postgres' }, escape: (name: string) => `"${name}"` }
			}
		} as any;

		await collectStoredFiles(manager, { kind: 'reset', tenantId: 't1', organizationIds: ['o1'] });

		const selects = query.mock.calls.map(([sql]) => String(sql)).filter((sql) => sql.startsWith('SELECT "'));
		expect(selects.find((sql) => sql.includes('FROM "screenshot"'))).not.toContain('IS NOT NULL');
		expect(selects.find((sql) => sql.includes('FROM "camshots"'))).toContain('"timeSlotId" IS NOT NULL');
	});
});

describe('deleteRowsAddressedTo: the workspace a person leaves keeps no row addressed to them (SQLite)', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeEach(async () => {
		dbPath = path.join(os.tmpdir(), `gauzy-addressed-rows-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		for (const table of ['invite', 'email_sent']) {
			await dataSource.query(
				`CREATE TABLE "${table}" ("id" varchar PRIMARY KEY, "tenantId" varchar, "email" varchar)`
			);
			await dataSource.query(
				`INSERT INTO "${table}" ("id", "tenantId", "email") VALUES
					('${table}-mine', '${TENANT}', 'Leaver@Example.test '),
					('${table}-coworker', '${TENANT}', 'stayer@example.test'),
					('${table}-other-workspace', '${OTHER}', 'leaver@example.test')`
			);
		}
	}, 30_000); // The first SQLite connection loads the native driver, slow on a busy machine.

	afterEach(async () => {
		if (dataSource?.isInitialized) await dataSource.destroy();
		fs.rmSync(dbPath, { force: true });
	});

	const ids = async (table: string) =>
		((await dataSource.query(`SELECT "id" FROM "${table}" ORDER BY "id"`)) as Array<{ id: string }>).map(
			({ id }) => id
		);

	it('deletes the invitations and sent-email history of the address, in that workspace only, whatever the case', async () => {
		await deleteRowsAddressedTo(dataSource.manager, TENANT, ' LEAVER@example.test');

		for (const table of ['invite', 'email_sent']) {
			expect(await ids(table)).toEqual([`${table}-coworker`, `${table}-other-workspace`]);
		}
	});

	it('matches an address with non-ASCII letters whatever their case, which SQLite LOWER does not fold', async () => {
		await dataSource.query(
			`INSERT INTO "email_sent" ("id", "tenantId", "email") VALUES ('accented', '${TENANT}', 'Élodie@Example.test')`
		);

		await deleteRowsAddressedTo(dataSource.manager, TENANT, 'élodie@example.test');

		expect(await ids('email_sent')).not.toContain('accented');
		expect(await ids('email_sent')).toHaveLength(3);
	});

	// MySQL's default collations (`utf8mb4_0900_ai_ci`) ignore accents, so its equality takes `josé@…` for `jose@…`.
	// Here SQLite's LOWER is replaced by one that drops accents too, which makes its equality behave the same way.
	it("keeps another person's rows that a database ignoring accents takes for the address (MySQL)", async () => {
		const sqlite = (dataSource.driver as any).databaseConnection;
		sqlite.function('lower', { deterministic: true }, (value: string | null) =>
			value === null ? null : value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
		);
		await dataSource.query(
			`INSERT INTO "invite" ("id", "tenantId", "email") VALUES
				('jose', '${TENANT}', 'Jose@Example.test'),
				('josé', '${TENANT}', 'josé@example.test')`
		);
		expect(
			await dataSource.query(`SELECT "id" FROM "invite" WHERE LOWER("email") = 'jose@example.test' ORDER BY "id"`)
		).toEqual([{ id: 'jose' }, { id: 'josé' }]);

		await deleteRowsAddressedTo(dataSource.manager, TENANT, 'jose@example.test');

		expect(await ids('invite')).toEqual(['invite-coworker', 'invite-mine', 'invite-other-workspace', 'josé']);
	});

	it('deletes nothing without a workspace or an address', async () => {
		await deleteRowsAddressedTo(dataSource.manager, '', 'leaver@example.test');
		await deleteRowsAddressedTo(dataSource.manager, TENANT, '  ');

		expect(await ids('invite')).toHaveLength(3);
		expect(await ids('email_sent')).toHaveLength(3);
	});

	it('skips a table the schema lacks', async () => {
		await dataSource.query('DROP TABLE "email_sent"');

		await expect(deleteRowsAddressedTo(dataSource.manager, TENANT, 'leaver@example.test')).resolves.toBeUndefined();
		expect(await ids('invite')).toEqual(['invite-coworker', 'invite-other-workspace']);
	});
});

describe('deleteRowsAddressedTo on MySQL', () => {
	/** A MySQL manager whose tables all exist and whose SELECTs answer `rows`; it records every other statement. */
	const mysql = (type: string, rows: Array<{ id: string; email: string | null }>) => {
		const query = jest.fn(async (sql: string) => {
			if (sql.includes('information_schema')) {
				return ['invite', 'email_sent'].flatMap((t) => ['id', 'tenantId', 'email'].map((c) => ({ t, c })));
			}
			return sql.startsWith('SELECT') ? rows : [];
		});
		const manager = {
			query,
			connection: { driver: { options: { type }, escape: (name: string) => '`' + name + '`' } }
		} as any;
		const statements = () =>
			query.mock.calls.filter(([sql]) => !String(sql).includes('information_schema')).map((call) => [...call]);
		return { manager, statements };
	};

	// Under REPEATABLE READ a plain SELECT answers from the transaction's snapshot, which misses a row committed since
	// its first read; the DELETE that took the rows before would still have reached it.
	it.each(['mysql', 'mariadb'])(
		'%s: reads the current rows (FOR UPDATE), then deletes only the address itself',
		async (type) => {
			const { manager, statements } = mysql(type, [
				{ id: 'mine', email: ' Jose@Example.test' },
				{ id: 'other', email: 'josé@example.test' },
				{ id: 'none', email: null }
			]);

			await deleteRowsAddressedTo(manager, TENANT, 'jose@example.test');

			expect(statements()).toEqual(
				['invite', 'email_sent'].flatMap((table) => [
					[
						`SELECT \`id\`, \`email\` FROM \`${table}\` WHERE \`tenantId\` = ? AND LOWER(TRIM(\`email\`)) = ? FOR UPDATE`,
						[TENANT, 'jose@example.test']
					],
					[`DELETE FROM \`${table}\` WHERE \`id\` IN (?)`, ['mine']]
				])
			);
		}
	);

	it('locks nothing on Postgres, which reads the rows committed before each statement', async () => {
		const query = jest.fn(async (sql: string) =>
			sql.includes('information_schema')
				? ['invite', 'email_sent'].flatMap((t) => ['id', 'tenantId', 'email'].map((c) => ({ t, c })))
				: []
		);
		const manager = {
			query,
			connection: { driver: { options: { type: 'postgres' }, escape: (name: string) => `"${name}"` } }
		} as any;

		await deleteRowsAddressedTo(manager, TENANT, 'jose@example.test');

		const selects = query.mock.calls.map(([sql]) => String(sql)).filter((sql) => sql.startsWith('SELECT "'));
		expect(selects).toHaveLength(2);
		expect(selects.every((sql) => !sql.includes('FOR UPDATE'))).toBe(true);
	});
});

describe('deleteStoredFiles: a file is counted as removed only when the provider removed it', () => {
	afterEach(() => jest.clearAllMocks());

	it('deletes through deleteFileOrFail, and counts a file the provider could not remove as failed', async () => {
		// `deleteFile` would resolve here (a provider without a client): the strict call is what tells the two apart.
		mockStorageProvider.deleteFile.mockResolvedValue(undefined);
		mockStorageProvider.deleteFileOrFail.mockImplementation(async (key: string) => {
			if (key.endsWith('unreachable.png')) {
				throw new Error(`The file "${key}" was not deleted: Wasabi storage is not configured.`);
			}
		});

		const removed = await deleteStoredFiles([
			{ table: 'image_asset', provider: 'WASABI' as never, key: `uploads/image_assets/${TENANT}/unreachable.png` },
			{ table: 'image_asset', provider: 'LOCAL' as never, key: `uploads/image_assets/${TENANT}/avatar.png` }
		] as never);

		expect(removed).toEqual({ deleted: 1, failed: 1 });
		expect(mockStorageProvider.deleteFileOrFail).toHaveBeenCalledTimes(2);
		expect(mockStorageProvider.deleteFile).not.toHaveBeenCalled();
	});
});
