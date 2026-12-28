/**
 * The services of the item master on MikroORM: the same cases their own specs run on TypeORM.
 *
 * The entities and the services read `DB_ORM` when they are loaded, so it is set before the first of them, and this
 * file loads them in a run of its own.
 */
process.env.DB_ORM = 'mikro-orm';

describe('on MikroORM', () => {
	it('runs the services on MikroORM', () => {
		const { getORMType, MultiORMEnum } = require('@gauzy/core');

		expect(getORMType()).toBe(MultiORMEnum.MikroORM);
	});

	require('./brand/brand.service.spec');
	require('./manufacturer/manufacturer.service.spec');
	require('./item-attribute/item-attribute.service.spec');
});
