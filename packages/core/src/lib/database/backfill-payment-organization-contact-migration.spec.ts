import { randomUUID } from 'node:crypto';
import { DataSource, QueryRunner } from 'typeorm';
import { BackfillPaymentOrganizationContact1791000094300 } from './migrations/1791000094300-BackfillPaymentOrganizationContact';

const TENANT = randomUUID();
const OTHER_TENANT = randomUUID();
const CONTACT = randomUUID();
const OTHER_CONTACT = randomUUID();

/** A query runner that answers as if the tables and columns were there, and records what it was asked. */
function recordingRunner(type: string, present = true) {
	return {
		connection: { options: { type } },
		hasTable: jest.fn(async () => present),
		hasColumn: jest.fn(async () => present),
		query: jest.fn(async (_sql: string) => [])
	};
}

describe('BackfillPaymentOrganizationContact1791000094300', () => {
	beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
	afterEach(() => jest.restoreAllMocks());

	describe('the statement of each database', () => {
		it('joins the invoice with UPDATE ... FROM on Postgres', async () => {
			const runner = recordingRunner('postgres');
			await new BackfillPaymentOrganizationContact1791000094300().up(runner as never);

			const sql = String(runner.query.mock.calls[0][0]);
			expect(runner.query).toHaveBeenCalledTimes(1);
			expect(sql).toContain('UPDATE "payment" AS p');
			expect(sql).toContain('FROM "invoice" AS i');
			expect(sql).toContain('p."organizationContactId" IS NULL');
		});

		it('joins the invoice with UPDATE ... INNER JOIN on MySQL', async () => {
			const runner = recordingRunner('mysql');
			await new BackfillPaymentOrganizationContact1791000094300().up(runner as never);

			const sql = String(runner.query.mock.calls[0][0]);
			expect(runner.query).toHaveBeenCalledTimes(1);
			expect(sql).toContain('INNER JOIN `invoice` AS i');
			expect(sql).toContain('p.`organizationContactId` IS NULL');
		});

		it.each(['sqlite', 'better-sqlite3'])('reads the invoice with a subquery on %s', async (type) => {
			const runner = recordingRunner(type);
			await new BackfillPaymentOrganizationContact1791000094300().up(runner as never);

			expect(String(runner.query.mock.calls[0][0])).toContain('SELECT i."toContactId" FROM "invoice" AS i');
		});

		it('refuses a database it does not know', async () => {
			const runner = recordingRunner('oracle');
			await expect(new BackfillPaymentOrganizationContact1791000094300().up(runner as never)).rejects.toThrow(
				'Unsupported database: oracle'
			);
		});

		it('does nothing where a table or a column is missing', async () => {
			const runner = recordingRunner('postgres', false);
			await new BackfillPaymentOrganizationContact1791000094300().up(runner as never);

			expect(runner.query).not.toHaveBeenCalled();
		});

		it('reverts nothing', async () => {
			await expect(new BackfillPaymentOrganizationContact1791000094300().down()).resolves.toBeUndefined();
		});
	});

	describe('on a real SQLite database', () => {
		let dataSource: DataSource;
		let queryRunner: QueryRunner;

		const insertInvoice = (id: string, tenantId: string, toContactId: string | null) =>
			queryRunner.query('INSERT INTO "invoice" ("id", "tenantId", "toContactId") VALUES (?, ?, ?)', [
				id,
				tenantId,
				toContactId
			]);

		const insertPayment = (id: string, tenantId: string, invoiceId: string | null, contactId: string | null) =>
			queryRunner.query(
				'INSERT INTO "payment" ("id", "tenantId", "invoiceId", "organizationContactId") VALUES (?, ?, ?, ?)',
				[id, tenantId, invoiceId, contactId]
			);

		const contactOf = async (id: string): Promise<string | null> => {
			const rows = await queryRunner.query(
				'SELECT "organizationContactId" AS contact FROM "payment" WHERE "id" = ?',
				[id]
			);
			return rows[0].contact;
		};

		beforeEach(async () => {
			dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
			await dataSource.initialize();
			queryRunner = dataSource.createQueryRunner();
			await queryRunner.query(
				'CREATE TABLE "invoice" ("id" varchar PRIMARY KEY, "tenantId" varchar, "toContactId" varchar)'
			);
			await queryRunner.query(
				'CREATE TABLE "payment" ("id" varchar PRIMARY KEY, "tenantId" varchar, "invoiceId" varchar, "organizationContactId" varchar)'
			);
		});

		afterEach(async () => {
			await queryRunner.release();
			await dataSource.destroy();
		});

		it('copies the invoice contact onto the payments that have none, and touches nothing else', async () => {
			await insertInvoice('invoice-with-contact', TENANT, CONTACT);
			await insertInvoice('invoice-without-contact', TENANT, null);
			await insertInvoice('invoice-of-another-tenant', OTHER_TENANT, CONTACT);
			await insertPayment('to-fill', TENANT, 'invoice-with-contact', null);
			await insertPayment('already-has-one', TENANT, 'invoice-with-contact', OTHER_CONTACT);
			await insertPayment('invoice-has-none', TENANT, 'invoice-without-contact', null);
			await insertPayment('no-invoice', TENANT, null, null);
			await insertPayment('invoice-of-another-tenant', TENANT, 'invoice-of-another-tenant', null);
			await insertPayment('invoice-missing', TENANT, 'invoice-that-is-gone', null);

			await new BackfillPaymentOrganizationContact1791000094300().up(queryRunner);

			expect(await contactOf('to-fill')).toBe(CONTACT);
			expect(await contactOf('already-has-one')).toBe(OTHER_CONTACT);
			expect(await contactOf('invoice-has-none')).toBeNull();
			expect(await contactOf('no-invoice')).toBeNull();
			expect(await contactOf('invoice-of-another-tenant')).toBeNull();
			expect(await contactOf('invoice-missing')).toBeNull();
		});

		it('changes nothing when it runs again', async () => {
			await insertInvoice('invoice-with-contact', TENANT, CONTACT);
			await insertPayment('to-fill', TENANT, 'invoice-with-contact', null);
			const migration = new BackfillPaymentOrganizationContact1791000094300();

			await migration.up(queryRunner);
			await queryRunner.query('UPDATE "invoice" SET "toContactId" = ? WHERE "id" = ?', [
				OTHER_CONTACT,
				'invoice-with-contact'
			]);
			await migration.up(queryRunner);

			expect(await contactOf('to-fill')).toBe(CONTACT);
		});
	});
});
