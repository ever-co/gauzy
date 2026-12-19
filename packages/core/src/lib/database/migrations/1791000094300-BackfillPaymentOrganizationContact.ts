import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { DatabaseTypeEnum } from '@gauzy/config';

type Dialect = 'postgres' | 'sqlite' | 'mysql';

const POSTGRES_STATEMENT = `
	UPDATE "payment" AS p
	SET "organizationContactId" = i."toContactId"
	FROM "invoice" AS i
	WHERE p."invoiceId" = i."id"
		AND p."tenantId" = i."tenantId"
		AND p."organizationId" = i."organizationId"
		AND p."organizationContactId" IS NULL
		AND i."toContactId" IS NOT NULL
		AND EXISTS (
			SELECT 1 FROM "organization_contact" AS c
			WHERE c."id" = i."toContactId"
				AND c."tenantId" = p."tenantId"
				AND c."organizationId" = p."organizationId"
		)`;

const MYSQL_STATEMENT = `
	UPDATE \`payment\` AS p
	INNER JOIN \`invoice\` AS i
		ON p.\`invoiceId\` = i.\`id\`
		AND p.\`tenantId\` = i.\`tenantId\`
		AND p.\`organizationId\` = i.\`organizationId\`
	SET p.\`organizationContactId\` = i.\`toContactId\`
	WHERE p.\`organizationContactId\` IS NULL
		AND i.\`toContactId\` IS NOT NULL
		AND EXISTS (
			SELECT 1 FROM \`organization_contact\` AS c
			WHERE c.\`id\` = i.\`toContactId\`
				AND c.\`tenantId\` = p.\`tenantId\`
				AND c.\`organizationId\` = p.\`organizationId\`
		)`;

const SQLITE_STATEMENT = `
	UPDATE "payment"
	SET "organizationContactId" = (
		SELECT i."toContactId" FROM "invoice" AS i
		WHERE i."id" = "payment"."invoiceId"
			AND i."tenantId" = "payment"."tenantId"
			AND i."organizationId" = "payment"."organizationId"
	)
	WHERE "organizationContactId" IS NULL
		AND EXISTS (
			SELECT 1 FROM "invoice" AS i
			WHERE i."id" = "payment"."invoiceId"
				AND i."tenantId" = "payment"."tenantId"
				AND i."organizationId" = "payment"."organizationId"
				AND i."toContactId" IS NOT NULL
				AND EXISTS (
					SELECT 1 FROM "organization_contact" AS c
					WHERE c."id" = i."toContactId"
						AND c."tenantId" = "payment"."tenantId"
						AND c."organizationId" = "payment"."organizationId"
				)
		)`;

const STATEMENTS: Record<Dialect, string> = {
	postgres: POSTGRES_STATEMENT,
	mysql: MYSQL_STATEMENT,
	sqlite: SQLITE_STATEMENT
};

/**
 * Gives a payment recorded from an invoice the contact that invoice is addressed to, when the payment has none. The
 * record-payment dialog dropped it until the payment form was fixed, so older payments are left out of the contact
 * charts, which read payments by their own contact.
 *
 * Only a payment without a contact is written, only from an invoice of the same tenant and organization, and only
 * a contact of that organization is copied: an invoice can name a contact of another organization of its tenant,
 * and such a contact is left where it is. Running it again changes nothing. `down` changes nothing: a copied
 * contact cannot be told from one the payment was recorded with.
 */
export class BackfillPaymentOrganizationContact1791000094300 implements MigrationInterface {
	name = 'BackfillPaymentOrganizationContact1791000094300';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));
		const hasPaymentColumns = await hasColumns(queryRunner, 'payment', [
			'invoiceId',
			'tenantId',
			'organizationId',
			'organizationContactId'
		]);
		const hasInvoiceColumns = await hasColumns(queryRunner, 'invoice', [
			'tenantId',
			'organizationId',
			'toContactId'
		]);
		const hasContactColumns = await hasColumns(queryRunner, 'organization_contact', ['tenantId', 'organizationId']);
		if (!hasPaymentColumns || !hasInvoiceColumns || !hasContactColumns) {
			return;
		}
		await queryRunner.query(STATEMENTS[dialectOf(queryRunner)]);
	}

	public async down(): Promise<void> {
		console.log(
			chalk.yellow(this.name + ': nothing to revert (a copied contact cannot be told from a recorded one).')
		);
	}
}

async function hasColumns(queryRunner: QueryRunner, table: string, columns: string[]): Promise<boolean> {
	if (!(await queryRunner.hasTable(table))) {
		return false;
	}
	for (const column of columns) {
		if (!(await queryRunner.hasColumn(table, column))) {
			return false;
		}
	}
	return true;
}

function dialectOf(queryRunner: QueryRunner): Dialect {
	switch (queryRunner.connection.options.type as DatabaseTypeEnum) {
		case DatabaseTypeEnum.postgres:
			return 'postgres';
		case DatabaseTypeEnum.sqlite:
		case DatabaseTypeEnum.betterSqlite3:
			return 'sqlite';
		case DatabaseTypeEnum.mysql:
			return 'mysql';
		default:
			throw new Error(`Unsupported database: ${queryRunner.connection.options.type}`);
	}
}
