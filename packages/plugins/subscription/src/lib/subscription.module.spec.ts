/**
 * The GraphQL host declares this plugin's resolvers as its own providers and imports `SubscriptionModule`
 * (`GraphqlApiModule.withPlugins`), so a resolver reaches this module's services only through its exports. A service a
 * resolver injects and this module keeps to itself is one Nest cannot resolve, and the host does not start.
 */

import { MODULE_METADATA } from '@nestjs/common/constants';
import { resolvers } from './graphql/resolvers';
import { SubscriptionModule } from './subscription.module';

describe('SubscriptionModule — what the GraphQL host resolves its resolvers with', () => {
	const provided: unknown[] = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, SubscriptionModule) ?? [];
	const exported: unknown[] = Reflect.getMetadata(MODULE_METADATA.EXPORTS, SubscriptionModule) ?? [];

	it.each(resolvers.map((resolver) => [resolver.name, resolver]))(
		'exports every service of its own that %s injects',
		(_name, resolver) => {
			const injected: unknown[] = Reflect.getMetadata('design:paramtypes', resolver) ?? [];
			const ownServices = injected.filter((dependency) => provided.includes(dependency));
			const unreachable = ownServices.filter((dependency) => !exported.includes(dependency));

			expect(injected.length).toBeGreaterThan(0);
			expect(unreachable.map((dependency) => (dependency as { name: string }).name)).toEqual([]);
		}
	);
});
