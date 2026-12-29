import { MigrationInterface, QueryRunner } from 'typeorm';
import { seedDefaultOffFeatures } from '@gauzy/core';
import { ATTENDANCE_FEATURE_ROWS } from '../../attendance.features';
import { ATTENDANCE_MIGRATION_LOCK } from '../attendance-migration-lock';

/**
 * Gives an existing installation the catalogue rows of `FEATURE_ATTENDANCE` and `FEATURE_TEAMS_PEOPLE_SELF_SERVICE`,
 * and each of its live tenants both features switched off. A fresh installation has the rows from the platform's
 * feature seed, and a tenant created later gets its toggles when the platform creates it.
 */
export class SeedAttendanceFeatures1791000096190 implements MigrationInterface {
	name = 'SeedAttendanceFeatures1791000096190';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await seedDefaultOffFeatures(queryRunner, ATTENDANCE_MIGRATION_LOCK, ATTENDANCE_FEATURE_ROWS);
	}

	public async down(): Promise<void> {
		// Changes nothing: the rows may be the platform seed's and the toggles an administrator's by now, and neither
		// can be told apart from what `up` wrote.
	}
}
