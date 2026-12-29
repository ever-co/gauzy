jest.mock('@gauzy/core', () => ({
	currentOrganizationBoundary: jest.fn(),
	RequestContext: {
		currentTenantId: () => 'ten',
		currentUserId: () => 'u1',
		currentOrganizationId: jest.fn(),
		currentEmployeeId: () => 'e1',
		currentUser: () => ({ id: 'u1' }),
		hasPermission: () => true
	}
}));
jest.mock('../entities/chat-conversation.entity', () => ({ ChatConversation: class {} }));
jest.mock('../entities/chat-member.entity', () => ({ ChatMember: class {} }));

import { ForbiddenException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { currentOrganizationBoundary, RequestContext } from '@gauzy/core';
import { ChatAccessService } from './chat-access.service';

/** Without a current organization chat covers the tenant, so only those who reach all of it may go without one. */
describe('ChatAccessService.caller', () => {
	const access = new ChatAccessService({} as DataSource);
	const boundary = currentOrganizationBoundary as unknown as jest.Mock;
	const organization = RequestContext.currentOrganizationId as unknown as jest.Mock;

	it('refuses someone confined to an organization who is a member of none', () => {
		organization.mockReturnValue(null);
		boundary.mockReturnValue({ organizationId: null });
		expect(() => access.caller()).toThrow(ForbiddenException);
	});

	it('lets a tenant admin in without one', () => {
		organization.mockReturnValue(null);
		boundary.mockReturnValue(null);
		expect(access.caller()).toMatchObject({ tenantId: 'ten', organizationId: null, userId: 'u1' });
	});

	it('lets a member in with theirs', () => {
		organization.mockReturnValue('org');
		boundary.mockReturnValue({ organizationId: 'org' });
		expect(access.caller()).toMatchObject({ organizationId: 'org' });
	});
});
