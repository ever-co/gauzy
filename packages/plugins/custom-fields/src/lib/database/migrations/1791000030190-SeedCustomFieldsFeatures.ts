import { MigrationInterface, QueryRunner } from 'typeorm';
import { seedDefaultOffFeatures } from '@gauzy/core';
import { CUSTOM_FIELDS_FEATURE_ROWS } from '../../custom-fields.features';
import { CUSTOM_FIELDS_MIGRATION_LOCK } from '../custom-fields-migration-lock';

/**
 * Gives an existing installation the catalogue rows of `FEATURE_CUSTOM_FIELDS` and `FEATURE_CUSTOM_RECORD_TYPES`, and
 * each of its live tenants both features switched off. A fresh installation has the rows from the platform's feature
 * seed, and a tenant created later gets its toggles when the platform creates it.
 */
export class SeedCustomFieldsFeatures1791000030190 implements MigrationInterface {
	name = 'SeedCustomFieldsFeatures1791000030190';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await seedDefaultOffFeatures(queryRunner, CUSTOM_FIELDS_MIGRATION_LOCK, CUSTOM_FIELDS_FEATURE_ROWS);
	}

	public async down(): Promise<void> {
		// Changes nothing: the rows may be the platform seed's and the toggles an administrator's by now, and neither
		// can be told apart from what `up` wrote.
	}
}
