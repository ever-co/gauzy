import { MigrationInterface, QueryRunner } from 'typeorm';
import { seedDefaultOffFeatures } from '@gauzy/core';
import { SHIFTS_FEATURE_ROW } from '../../shifts.features';
import { SHIFTS_MIGRATION_LOCK } from '../shifts-migration-lock';

/**
 * Gives an existing installation the catalogue row of `FEATURE_SHIFTS`, and each of its live tenants the feature
 * switched off. A fresh installation has the row from the platform's feature seed, and a tenant created later gets
 * its toggle when the platform creates it.
 */
export class SeedShiftsFeature1791000096290 implements MigrationInterface {
	name = 'SeedShiftsFeature1791000096290';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await seedDefaultOffFeatures(queryRunner, SHIFTS_MIGRATION_LOCK, [SHIFTS_FEATURE_ROW]);
	}

	public async down(): Promise<void> {
		// Changes nothing: the row may be the platform seed's and the toggles an administrator's by now, and neither
		// can be told apart from what `up` wrote.
	}
}
