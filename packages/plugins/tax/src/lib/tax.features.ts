import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The feature codes this plugin gates its endpoints with.
 *
 * @param code The feature code.
 * @returns The code, as the platform feature enum.
 */
function feature(code: string): FeatureEnum {
	return code as unknown as FeatureEnum;
}

/**
 * Feature flags the tax domain uses.
 *
 * The module flag is read through `@FeatureFlag` on every controller and resolver this plugin registers.
 * Carts, orders and subscriptions reach the tax services in process, so the flag never changes what they
 * are charged.
 */
export const TaxFeatures = {
	/** Tax categories, rates, rate parts and regimes. */
	TAX: feature('FEATURE_TAX')
} as const;

/**
 * The feature flags the tax plugin contributes.
 *
 * A contributed feature is registered in the platform feature catalogue and starts from the
 * `defaultEnabled` declared here: the module flag is on, because categories and rates only ever change
 * what a caller that asks for them is charged, and the legacy per-variant tax value stays the fallback
 * for an organization that has not defined any category. The provider flag is off, because delegating
 * the calculation to an external engine is an egress decision a tenant makes deliberately, once it has
 * the integration credentials.
 */
export const TAX_FEATURES: PluginFeatureContribution[] = [
	{
		code: 'FEATURE_TAX',
		name: 'Tax',
		description: 'Tax categories, rates and resolution for the things a tenant sells and the parties it sells to.',
		defaultEnabled: true
	},
	{
		code: 'FEATURE_TAX_PROVIDER',
		name: 'Tax provider',
		description: 'Delegating tax calculation to an external engine through integration credentials.',
		defaultEnabled: false,
		dependsOn: ['FEATURE_TAX']
	}
];
