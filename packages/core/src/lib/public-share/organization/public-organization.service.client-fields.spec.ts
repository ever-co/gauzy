jest.mock('../../core/entities/internal', () => ({}));
jest.mock('../../organization/repository/type-orm-organization.repository', () => ({}));
jest.mock('../../organization/repository/mikro-orm-organization.repository', () => ({}));
jest.mock('../../organization-contact/repository/type-orm-organization-contact.repository', () => ({}));
jest.mock('../../organization-contact/repository/mikro-orm-organization-contact.repository', () => ({}));
jest.mock('../../organization-project/repository/type-orm-organization-project.repository', () => ({}));
jest.mock('../../organization-project/repository/mikro-orm-organization-project.repository', () => ({}));

import { PublicOrganizationService } from './public-organization.service';

describe('PublicOrganizationService: the client list of the public page', () => {
	it('reads the id, name and picture of a client, never the address, phone or budget', async () => {
		const findAndCount = jest.fn().mockResolvedValue([[{ id: 'c1' }], 1]);
		const unused = {} as any;
		const service = new PublicOrganizationService(unused, unused, { findAndCount } as any, unused, unused, unused);

		const answered = await service.findPublicClientsByOrganization({ organizationId: 'org1' });

		expect(answered).toEqual({ items: [{ id: 'c1' }], total: 1 });
		expect(findAndCount).toHaveBeenCalledWith({
			where: { organizationId: 'org1' },
			select: { id: true, name: true, imageUrl: true }
		});
	});
});
