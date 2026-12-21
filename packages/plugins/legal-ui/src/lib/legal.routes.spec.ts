import { PageRouteRegistryService } from '@gauzy/ui-core/core';
import { createLegalRoutes } from './legal.routes';

describe('legal routes', () => {
	it('opens the Terms at the link the API publishes for them (/legal/tos)', () => {
		const [{ children }] = createLegalRoutes({} as PageRouteRegistryService);

		expect(children).toContainEqual({ path: 'tos', redirectTo: 'terms', pathMatch: 'full' });
		expect(children.some(({ path, component }) => path === 'terms' && !!component)).toBe(true);
	});
});
