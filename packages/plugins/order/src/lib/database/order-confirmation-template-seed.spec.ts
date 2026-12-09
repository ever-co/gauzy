/**
 * The seed of the `order-confirmation` email template on an installation set up before it existed.
 *
 * The template's files and the seeding are the kernel's (`EmailTemplateUtils.migrateEmailTemplates`, which every
 * kernel template seed calls); what this file owns is that the order set asks for this one template, that a failure
 * never stops an upgrade, and that `down` leaves a template a tenant may have edited where it is. `@gauzy/core` is
 * doubled at the module boundary for the reason the package's other suites state: its barrel boots the whole
 * application graph.
 */
const mockMigrateEmailTemplates = jest.fn(async (..._args: unknown[]) => undefined);

jest.mock('@gauzy/core', () => ({
	EmailTemplateUtils: {
		migrateEmailTemplates: (...args: unknown[]) => mockMigrateEmailTemplates(...args)
	}
}));

import { EmailTemplateEnum } from '@gauzy/contracts';
import { ALL_ORDER_MIGRATIONS } from './order-migrations';
import { SeedOrderConfirmationEmailTemplate1791000020190 } from './migrations/1791000020190-SeedOrderConfirmationEmailTemplate';

/** The timestamp a migration class carries at the end of its name. */
function timestampOf(migration: { name: string }): number {
	return Number(/(\d{13})$/.exec(migration.name)?.[1]);
}

describe('SeedOrderConfirmationEmailTemplate1791000020190', () => {
	const queryRunner = { connection: { options: { type: 'sqlite' } } } as never;

	beforeEach(() => {
		mockMigrateEmailTemplates.mockClear();
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		jest.spyOn(console, 'error').mockImplementation(() => undefined);
	});

	afterEach(() => jest.restoreAllMocks());

	it.each(['sqlite', 'better-sqlite3', 'postgres', 'mysql'])(
		'seeds the order-confirmation template, and only it, through the kernel template seeding on %s',
		async (type) => {
			const runner = { connection: { options: { type } } } as never;

			await new SeedOrderConfirmationEmailTemplate1791000020190().up(runner);

			expect(mockMigrateEmailTemplates).toHaveBeenCalledTimes(1);
			expect(mockMigrateEmailTemplates).toHaveBeenCalledWith(runner, EmailTemplateEnum.ORDER_CONFIRMATION);
			expect(EmailTemplateEnum.ORDER_CONFIRMATION).toBe('order-confirmation');
		}
	);

	it('refuses a dialect the platform does not run on, and seeds nothing', async () => {
		const runner = { connection: { options: { type: 'oracle' } } } as never;

		await expect(new SeedOrderConfirmationEmailTemplate1791000020190().up(runner)).rejects.toThrow(
			'Unsupported database: oracle'
		);

		expect(mockMigrateEmailTemplates).not.toHaveBeenCalled();
	});

	it('logs a failed seed rather than raising it, so the upgrade goes on', async () => {
		mockMigrateEmailTemplates.mockRejectedValueOnce(new Error('disk full'));

		await expect(new SeedOrderConfirmationEmailTemplate1791000020190().up(queryRunner)).resolves.toBeUndefined();

		expect(console.error).toHaveBeenCalledWith(
			'Error while migrating email templates for order-confirmation:',
			expect.any(Error)
		);
	});

	it('leaves the template where it is on the way down', async () => {
		await expect(new SeedOrderConfirmationEmailTemplate1791000020190().down()).resolves.toBeUndefined();

		expect(mockMigrateEmailTemplates).not.toHaveBeenCalled();
	});

	it('is in the plugin set, after every tick before it, and its name is its class’s', () => {
		const seed = timestampOf(SeedOrderConfirmationEmailTemplate1791000020190);
		const others = ALL_ORDER_MIGRATIONS.filter(
			(migration) => migration !== SeedOrderConfirmationEmailTemplate1791000020190
		);

		expect(ALL_ORDER_MIGRATIONS).toContain(SeedOrderConfirmationEmailTemplate1791000020190);
		expect(others.every((migration) => timestampOf(migration) < seed)).toBe(true);
		expect(new SeedOrderConfirmationEmailTemplate1791000020190().name).toBe(
			SeedOrderConfirmationEmailTemplate1791000020190.name
		);
	});
});
