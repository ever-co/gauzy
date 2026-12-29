/**
 * This import must stay FIRST, before any import that pulls a core service or controller: see
 * `channel.controller.spec.ts` for the cycle it avoids.
 */
import '../../core/entities/internal';

import { OrganizationContact } from '../../core/entities/internal';
import { ORGANIZATION_CONTACT_CRM_FIELDS } from '../../shared/crm-fields';
import { PublicOrganizationService } from './public-organization.service';

describe('the public list of an organization’s clients', () => {
	it('serves what it always did, without what the CRM keeps on a contact', async () => {
		const stored = Object.assign(new OrganizationContact(), {
			id: 'client-1',
			name: 'The Mill',
			...Object.fromEntries(ORGANIZATION_CONTACT_CRM_FIELDS.map((field) => [field, `the ${field}`]))
		});
		const findAndCount = jest.fn(async ({ select }: { select?: object }) => {
			const selected = Object.keys(select ?? stored).map((field) => [field, stored[field]]);

			return [[Object.assign(new OrganizationContact(), Object.fromEntries(selected))], 1];
		});
		const service = new PublicOrganizationService(
			undefined as never,
			undefined as never,
			{ findAndCount } as never,
			undefined as never,
			undefined as never,
			undefined as never
		);

		const { items, total } = await service.findPublicClientsByOrganization({ organizationId: 'organization-1' });

		expect(findAndCount).toHaveBeenCalledWith(
			expect.objectContaining({ where: { organizationId: 'organization-1' } })
		);
		expect(total).toBe(1);
		expect(items[0]).toBeInstanceOf(OrganizationContact);
		expect(items[0]).toMatchObject({ id: 'client-1', name: 'The Mill' });
		expect(ORGANIZATION_CONTACT_CRM_FIELDS.filter((field) => field in items[0])).toEqual([]);
	});
});
