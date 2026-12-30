import { MigrationInterface, QueryRunner } from 'typeorm';
import { seedDefaultOffFeatures } from '@gauzy/core';
import { FIXED_ASSETS_FEATURE_ROW } from '../../fixed-assets.features';
import { FIXED_ASSETS_MIGRATION_LOCK } from '../fixed-assets-migration-lock';

/**
 * Gives an existing installation the catalogue row of `FEATURE_FIXED_ASSETS`, and each of its live tenants the feature
 * switched off. A fresh installation has the row from the platform's feature seed, and a tenant created later gets
 * its toggle when the platform creates it.
 */
export class SeedFixedAssetsFeature1791000080190 implements MigrationInterface {
	name = 'SeedFixedAssetsFeature1791000080190';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await seedDefaultOffFeatures(queryRunner, FIXED_ASSETS_MIGRATION_LOCK, [FIXED_ASSETS_FEATURE_ROW]);
	}

	public async down(): Promise<void> {
		// Changes nothing: the row may be the platform seed's and the toggles an administrator's by now, and neither
		// can be told apart from what `up` wrote.
	}
}
