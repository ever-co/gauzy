// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../core/entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { RequestContext } from '../core/context';
import { EmailTemplateResolver } from './email-template.resolver';

const OWN = '3d000000-0000-4000-8000-0000000000b1';
const OTHER = '3d000000-0000-4000-8000-0000000000b2';
const ID = '3d000000-0000-4000-8000-0000000000d1';

/** The mutations that take an organization apply the rule the bodies of the REST routes apply. */
describe('EmailTemplateResolver: the organization an input names', () => {
	const service = { create: jest.fn(), update: jest.fn(), findOneByIdString: jest.fn() };
	const commandBus = { execute: jest.fn() };
	const input = { name: 'task/html', languageCode: 'en', mjml: '', subject: '' };
	let resolver: EmailTemplateResolver;
	let isAdmin: boolean;

	const writes: [string, (organizationId?: string | null) => Promise<unknown>, jest.Mock][] = [
		['create', (organizationId) => resolver.createEmailTemplate({ ...input, organizationId } as any), service.create],
		['update', (organizationId) => resolver.updateEmailTemplate({ id: ID, organizationId }), service.update],
		['save', (organizationId) => resolver.saveEmailTemplate({ ...input, organizationId } as any), commandBus.execute]
	];

	beforeEach(() => {
		jest.clearAllMocks();
		isAdmin = false;
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: 'member' } as any);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant');
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(OWN);
		jest.spyOn(RequestContext, 'hasRoles').mockImplementation(() => isAdmin);
		resolver = new EmailTemplateResolver(service as any, {} as any, commandBus as any);
	});

	afterEach(() => jest.restoreAllMocks());

	it.each(writes)('%s: refuses another organization to a member of one', async (_name, write, stored) => {
		await expect(write(OTHER)).rejects.toThrow(ForbiddenException);
		expect(stored).not.toHaveBeenCalled();
	});

	it.each(writes)('%s: takes the own organization, and none', async (_name, write, stored) => {
		await write(OWN);
		await write(null);
		await write(undefined);

		expect(stored).toHaveBeenCalledTimes(3);
	});

	it.each(writes)('%s: takes any organization from an admin', async (_name, write, stored) => {
		isAdmin = true;

		await write(OTHER);

		expect(stored).toHaveBeenCalledTimes(1);
	});
});
