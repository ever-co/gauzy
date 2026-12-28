// Only the column options are read: the decorators record them, and the rest of the core is not needed.
const mockColumns: Record<string, any> = {};
jest.mock('@gauzy/core', () => {
	const decorator = () => () => undefined;
	return new Proxy(
		{
			BaseEntity: class {},
			TenantOrganizationBaseEntity: class {},
			ColumnNumericTransformerPipe: jest.requireActual(
				'../../../../../../core/src/lib/shared/pipes/column-numeric-transformer.pipe'
			).ColumnNumericTransformerPipe,
			MultiORMColumn: (options: object) => (target: object, key: string) => {
				mockColumns[`${target.constructor.name}.${key}`] = options;
			}
		} as any,
		{ get: (target, key: string) => (key === '__esModule' ? false : key in target ? target[key] : decorator) }
	);
});
jest.mock('./plugin.entity', () => ({ Plugin: class {} }));
jest.mock('./plugin-subscription.entity', () => ({ PluginSubscription: class {} }));

import './plugin-billing.entity';
import './plugin-subscription-plan.entity';

/**
 * PostgreSQL and MySQL answer a `decimal` as a string: 10.00 and 20.00 added up to "010.0020.00" in the billing summary,
 * and a plan priced "0.00" was not free.
 */
describe('the money columns of the registry', () => {
	it.each([
		'PluginBilling.amount',
		'PluginSubscriptionPlan.price',
		'PluginSubscriptionPlan.setupFee',
		'PluginSubscriptionPlan.discountPercentage'
	])('%s is read as a number', (column) => {
		expect(mockColumns[column].transformer.from('10.50')).toBe(10.5);
	});
});
