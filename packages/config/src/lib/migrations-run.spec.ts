import { runsMigrationsOnBoot, waitsForMigrationsOnBoot } from './migrations-run';

describe('DB_MIGRATIONS_RUN', () => {
	describe('runsMigrationsOnBoot', () => {
		it('runs the migrations at boot when nothing is set, as every installation did before the flag', () => {
			expect(runsMigrationsOnBoot({})).toBe(true);
			expect(runsMigrationsOnBoot({ DB_SYNCHRONIZE: 'false' })).toBe(true);
			expect(runsMigrationsOnBoot({ DB_MIGRATIONS_RUN: '' })).toBe(true);
			expect(runsMigrationsOnBoot({ DB_MIGRATIONS_RUN: '  ' })).toBe(true);
		});

		it('never runs them under DB_SYNCHRONIZE=true, whatever the flag says', () => {
			expect(runsMigrationsOnBoot({ DB_SYNCHRONIZE: 'true' })).toBe(false);
			expect(runsMigrationsOnBoot({ DB_SYNCHRONIZE: 'true', DB_MIGRATIONS_RUN: 'true' })).toBe(false);
		});

		it.each(['false', 'FALSE', ' false '])('does not run them with DB_MIGRATIONS_RUN=%p', (value) => {
			expect(runsMigrationsOnBoot({ DB_MIGRATIONS_RUN: value })).toBe(false);
		});

		it.each(['true', 'True'])('runs them with DB_MIGRATIONS_RUN=%p', (value) => {
			expect(runsMigrationsOnBoot({ DB_MIGRATIONS_RUN: value })).toBe(true);
		});

		it.each(['0', 'no', 'off', 'yes', 'disabled'])('refuses DB_MIGRATIONS_RUN=%p instead of migrating', (value) => {
			expect(() => runsMigrationsOnBoot({ DB_MIGRATIONS_RUN: value })).toThrow(
				`DB_MIGRATIONS_RUN must be "true" or "false", got "${value}".`
			);
			// Also under DB_SYNCHRONIZE=true: the typo is reported wherever the flag is read.
			expect(() => runsMigrationsOnBoot({ DB_MIGRATIONS_RUN: value, DB_SYNCHRONIZE: 'true' })).toThrow(
				'DB_MIGRATIONS_RUN'
			);
		});

		it('reads the process environment by default', () => {
			const before = process.env.DB_MIGRATIONS_RUN;
			const synchronize = process.env.DB_SYNCHRONIZE;
			const wait = process.env.DB_MIGRATIONS_WAIT;
			try {
				delete process.env.DB_SYNCHRONIZE;
				delete process.env.DB_MIGRATIONS_WAIT;
				process.env.DB_MIGRATIONS_RUN = 'false';
				expect(runsMigrationsOnBoot()).toBe(false);
				expect(waitsForMigrationsOnBoot()).toBe(true);
			} finally {
				restore('DB_MIGRATIONS_RUN', before);
				restore('DB_SYNCHRONIZE', synchronize);
				restore('DB_MIGRATIONS_WAIT', wait);
			}
		});
	});

	describe('waitsForMigrationsOnBoot', () => {
		it('does not wait while this process runs the migrations itself', () => {
			expect(waitsForMigrationsOnBoot({})).toBe(false);
			expect(waitsForMigrationsOnBoot({ DB_MIGRATIONS_RUN: 'true' })).toBe(false);
			expect(waitsForMigrationsOnBoot({ DB_MIGRATIONS_WAIT: 'true' })).toBe(false);
		});

		it('waits for the dedicated run once boot-time migrations are off', () => {
			expect(waitsForMigrationsOnBoot({ DB_MIGRATIONS_RUN: 'false' })).toBe(true);
			expect(waitsForMigrationsOnBoot({ DB_MIGRATIONS_RUN: 'false', DB_MIGRATIONS_WAIT: 'true' })).toBe(true);
		});

		it('boots without waiting with DB_MIGRATIONS_WAIT=false', () => {
			expect(waitsForMigrationsOnBoot({ DB_MIGRATIONS_RUN: 'false', DB_MIGRATIONS_WAIT: 'false' })).toBe(false);
		});

		it('never waits under DB_SYNCHRONIZE=true, where no migration is ever recorded', () => {
			expect(waitsForMigrationsOnBoot({ DB_MIGRATIONS_RUN: 'false', DB_SYNCHRONIZE: 'true' })).toBe(false);
		});

		it('refuses a value that is neither true nor false', () => {
			expect(() => waitsForMigrationsOnBoot({ DB_MIGRATIONS_RUN: 'false', DB_MIGRATIONS_WAIT: 'nope' })).toThrow(
				'DB_MIGRATIONS_WAIT must be "true" or "false", got "nope".'
			);
		});

		it('does not read DB_MIGRATIONS_WAIT where it decides nothing', () => {
			// A process that migrates itself, or one under DB_SYNCHRONIZE=true, has no use for the variable.
			expect(waitsForMigrationsOnBoot({ DB_MIGRATIONS_WAIT: 'nope' })).toBe(false);
			expect(waitsForMigrationsOnBoot({ DB_MIGRATIONS_RUN: 'true', DB_MIGRATIONS_WAIT: 'nope' })).toBe(false);
			expect(
				waitsForMigrationsOnBoot({
					DB_MIGRATIONS_RUN: 'false',
					DB_SYNCHRONIZE: 'true',
					DB_MIGRATIONS_WAIT: 'nope'
				})
			).toBe(false);
			// DB_MIGRATIONS_RUN itself is always checked.
			expect(() => waitsForMigrationsOnBoot({ DB_MIGRATIONS_RUN: 'nope' })).toThrow('DB_MIGRATIONS_RUN');
		});
	});
});

function restore(name: string, value: string | undefined): void {
	if (value === undefined) {
		delete process.env[name];
	} else {
		process.env[name] = value;
	}
}
