/**
 * Load the entity graph FIRST, as the application does: the controller and service reach the entities,
 * whose import through the validators otherwise leaves an entity decorator undefined.
 */
import '../core/entities/internal';

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { RequestApprovalController } from './request-approval.controller';
import { RequestApprovalService } from './request-approval.service';

/**
 * `GET /request-approval` takes the organization from the `data` JSON, which no DTO validates, and builds its own
 * query, which the CRUD base's organization scope never reaches. It answers 403 for an organization the user is not a
 * member of, like `GET /time-off-request`, and still lists the caller's own organization when none is named.
 */
describe('RequestApprovalController.findAll, the organization a request names', () => {
	const MINE = '11111111-1111-4111-8111-111111111111';
	const THEIRS = '22222222-2222-4222-8222-222222222222';

	let findAllRequestApprovals: jest.SpyInstance;
	let controller: RequestApprovalController;

	beforeEach(() => {
		// The membership lookup: a `user_organization` row exists for the caller's own organization only.
		const manager = {
			count: jest.fn(async (_entity, { where }) => (where.organizationId === MINE ? 1 : 0))
		};
		const service = new RequestApprovalService(
			{ manager } as any,
			{} as any,
			{} as any,
			{} as any,
			{} as any,
			{} as any
		);
		findAllRequestApprovals = jest
			.spyOn(service, 'findAllRequestApprovals')
			.mockResolvedValue({ items: [], total: 0 });
		controller = new RequestApprovalController(service, {} as any);

		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1');
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue('user-1');
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(MINE);
		jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(false);
	});

	afterEach(() => jest.restoreAllMocks());

	const list = (findInput: Record<string, unknown>) => controller.findAll({ relations: [], findInput });

	it('answers 403 for an organization the user is not a member of, before listing', async () => {
		await expect(list({ organizationId: THEIRS })).rejects.toBeInstanceOf(ForbiddenException);
		expect(findAllRequestApprovals).not.toHaveBeenCalled();
	});

	it.each([[{ $ne: MINE }], [[MINE, THEIRS]], ['not-a-uuid']])(
		'answers 400 for an organization id %j that is not a UUID',
		async (organizationId) => {
			await expect(list({ organizationId })).rejects.toBeInstanceOf(BadRequestException);
			expect(findAllRequestApprovals).not.toHaveBeenCalled();
		}
	);

	it("lists the user's own organization when the request names it", async () => {
		await list({ organizationId: MINE });

		expect(findAllRequestApprovals).toHaveBeenCalledWith({ relations: [] }, { organizationId: MINE });
	});

	it.each([[undefined], [{}], [{ relations: [] }]])('still lists when the request names none (%j)', async (data) => {
		await controller.findAll(data);

		expect(findAllRequestApprovals).toHaveBeenCalledWith({ relations: [] }, {});
	});

	it('lets an administrator name another organization of the tenant', async () => {
		jest.spyOn(RequestContext, 'hasRoles').mockImplementation((roles) => roles.includes(RolesEnum.ADMIN));
		const service = controller['requestApprovalService'];
		jest.spyOn(service.typeOrmRequestApprovalRepository.manager, 'count').mockResolvedValue(1);

		await list({ organizationId: THEIRS });

		expect(findAllRequestApprovals).toHaveBeenCalledWith({ relations: [] }, { organizationId: THEIRS });
	});
});
