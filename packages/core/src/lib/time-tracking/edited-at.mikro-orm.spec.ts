/**
 * A timesheet or a time log starts without a date of editing. `editedAt` is declared twice, and under MikroORM the
 * declaration that did not allow an empty value won: starting the timer failed with "Can't create timesheet".
 */
describe('editedAt under MikroORM', () => {
	const nullable: Record<string, boolean | undefined> = {};

	beforeAll(async () => {
		const previous = process.env.DB_ORM;
		process.env.DB_ORM = 'mikro-orm';
		try {
			await jest.isolateModulesAsync(async () => {
				const { MetadataStorage } = require('@mikro-orm/core');
				MetadataStorage.clear();
				const { TimeLog, Timesheet } = require('../core/entities/internal');

				for (const entity of [TimeLog, Timesheet]) {
					const { properties } = MetadataStorage.getMetadataFromDecorator(entity);
					nullable[entity.name] = properties.editedAt?.nullable;
				}
			});
		} finally {
			if (previous === undefined) {
				delete process.env.DB_ORM;
			} else {
				process.env.DB_ORM = previous;
			}
		}
	});

	it.each(['TimeLog', 'Timesheet'])('may be empty on a %s', (entity) => {
		expect(nullable[entity]).toBe(true);
	});
});
