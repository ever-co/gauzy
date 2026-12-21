import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { getMetadataArgsStorage } from 'typeorm';

/**
 * The organization's time tracking controls and the slot's `activityMeasured` on both ORMs: each setting defaults
 * to what the platform did before it, and the slot mark is nullable, so every existing slot reads as measured.
 *
 * The column decorator reads `DB_ORM` when an entity class is decorated, so each ORM's entities are loaded in
 * their own module registry with the variable set, and the variable is restored straight away.
 */
function loadUnder<T>(orm: 'mikro-orm' | 'typeorm', load: () => T): T {
	const previous = process.env.DB_ORM;
	process.env.DB_ORM = orm;
	try {
		let loaded: T;
		jest.isolateModules(() => {
			loaded = load();
		});
		return loaded;
	} finally {
		if (previous === undefined) {
			delete process.env.DB_ORM;
		} else {
			process.env.DB_ORM = previous;
		}
	}
}

const entities = () => ({
	Organization: require('./organization.entity').Organization,
	TimeSlot: require('../time-tracking/time-slot/time-slot.entity').TimeSlot,
	// The registry the entities were decorated in
	MetadataStorage: require('@mikro-orm/core').MetadataStorage
});

const SETTINGS: Array<[string, boolean]> = [
	['timeFollowsTaskProject', false],
	['allowWebTimer', true],
	['measureActivityLevel', true]
];

describe('time tracking controls on the entities', () => {
	describe('TypeORM', () => {
		const { Organization, TimeSlot } = loadUnder('typeorm', entities);
		const columnOf = (target: Function, propertyName: string) =>
			getMetadataArgsStorage().columns.find(
				(column) => column.target === target && column.propertyName === propertyName
			);

		it.each(SETTINGS)('declares organization.%s with its default %s', (setting, value) => {
			expect(columnOf(Organization, setting)?.options).toMatchObject({ default: value });
		});

		it('declares time_slot.activityMeasured nullable with no default', () => {
			const options = columnOf(TimeSlot, 'activityMeasured')?.options;

			expect(options).toMatchObject({ nullable: true });
			expect(options?.default).toBeUndefined();
		});

		it('refuses a setting or a slot mark that is not a boolean, and accepts them left out', async () => {
			const refused = await validate(
				plainToInstance(Organization, {
					allowWebTimer: 'no',
					measureActivityLevel: 1,
					timeFollowsTaskProject: 'x'
				}),
				{ skipMissingProperties: true }
			);
			const properties = refused.map(({ property }) => property);

			expect(properties).toEqual(
				expect.arrayContaining(['allowWebTimer', 'measureActivityLevel', 'timeFollowsTaskProject'])
			);
			const slot = await validate(plainToInstance(TimeSlot, { activityMeasured: 'no' }), {
				skipMissingProperties: true
			});
			expect(slot.map(({ property }) => property)).toContain('activityMeasured');
			const leftOut = await validate(plainToInstance(Organization, {}), { skipMissingProperties: true });
			expect(leftOut.map(({ property }) => property)).not.toEqual(expect.arrayContaining(['allowWebTimer']));
		});
	});

	describe('MikroORM', () => {
		const { Organization, TimeSlot, MetadataStorage } = loadUnder('mikro-orm', entities);
		const propertyOf = (target: Function, name: string) =>
			MetadataStorage.getMetadataFromDecorator(target).properties[name];

		it.each(SETTINGS)('declares organization.%s with its default %s', (setting, value) => {
			expect(propertyOf(Organization, setting)).toMatchObject({ default: value });
		});

		it('declares time_slot.activityMeasured nullable with no default', () => {
			const property = propertyOf(TimeSlot, 'activityMeasured');

			expect(property).toMatchObject({ nullable: true });
			expect(property.default).toBeUndefined();
		});
	});
});
