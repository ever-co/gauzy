import { MigrationInterface, QueryRunner } from 'typeorm';
import { logMigrationProgress } from './migration-progress';

class AddActivityIndex1790000021000 implements MigrationInterface {
	name = 'AddActivityIndex1790000021000';
	ranWith: QueryRunner | undefined;

	async up(queryRunner: QueryRunner): Promise<void> {
		this.ranWith = queryRunner;
	}

	async down(): Promise<void> {
		return undefined;
	}
}

/** A migration that names itself only by its class, as older ones do. */
class SeedPermissions1790000021100 implements MigrationInterface {
	async up(): Promise<void> {
		throw new Error('deadlock detected');
	}

	async down(): Promise<void> {
		return undefined;
	}
}

describe('logMigrationProgress', () => {
	const queryRunner = {} as QueryRunner;

	it('logs when up() starts and when it finishes, and runs it with the same query runner', async () => {
		const migration = new AddActivityIndex1790000021000();
		const lines: string[] = [];
		logMigrationProgress({ migrations: [migration] }, (line) => lines.push(line));

		await migration.up(queryRunner);

		expect(migration.ranWith).toBe(queryRunner);
		expect(lines).toHaveLength(2);
		expect(lines[0]).toBe('[migration] AddActivityIndex1790000021000: started');
		expect(lines[1]).toMatch(/^\[migration\] AddActivityIndex1790000021000: up\(\) finished in \d+ ms$/);
	});

	it('reports each migration once when it is asked twice for the same data source', async () => {
		const migration = new AddActivityIndex1790000021000();
		const dataSource = { migrations: [migration] };
		const lines: string[] = [];
		logMigrationProgress(dataSource, (line) => lines.push(line));
		logMigrationProgress(dataSource, (line) => lines.push(line));

		await migration.up(queryRunner);

		expect(lines).toHaveLength(2);
		expect(lines[0]).toBe('[migration] AddActivityIndex1790000021000: started');
	});

	it('logs a failed migration and passes its error on', async () => {
		const migration = new SeedPermissions1790000021100();
		const lines: string[] = [];
		logMigrationProgress({ migrations: [migration] }, (line) => lines.push(line));

		await expect(migration.up()).rejects.toThrow('deadlock detected');

		expect(lines[0]).toBe('[migration] SeedPermissions1790000021100: started');
		expect(lines[1]).toMatch(/^\[migration\] SeedPermissions1790000021100: FAILED after \d+ ms$/);
		expect(lines).toHaveLength(2);
	});

	it('logs nothing for a migration that is never run, and leaves down() alone', async () => {
		const migration = new AddActivityIndex1790000021000();
		const down = migration.down;
		const lines: string[] = [];

		logMigrationProgress({ migrations: [migration] }, (line) => lines.push(line));

		expect(lines).toEqual([]);
		expect(migration.down).toBe(down);
	});
});
