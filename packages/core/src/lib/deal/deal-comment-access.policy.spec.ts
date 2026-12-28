import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BaseEntityEnum, PermissionsEnum } from '@gauzy/contracts';
import { COMMENT_PARENT_ACCESS_POLICY } from '../comment/parent-access/comment-parent-access-policy.decorator';
import { CommentParentAccessService } from '../comment/parent-access/comment-parent-access.service';
import { RequestContext } from '../core/context/request-context';
import { DealCommentAccessPolicy } from './deal-comment-access.policy';

// The policy reads deals through the service; loading the real one would pull in the whole entity graph.
jest.mock('./deal.service', () => ({ DealService: class {} }));

const DEAL_ID = '6d7c4a3e-1b2f-4c5d-8e9f-0a1b2c3d4e5f';
const OTHER_DEAL_ID = '6d7c4a3e-1b2f-4c5d-8e9f-0a1b2c3d4e60';

const holding = (...permissions: PermissionsEnum[]) =>
	jest
		.spyOn(RequestContext, 'hasAnyPermission')
		.mockImplementation((wanted: PermissionsEnum[]) =>
			wanted.some((permission) => permissions.includes(permission))
		);

/** The deals the scoped read of the caller finds: `DEAL_ID` and no other. */
const dealService = () => ({
	findOneByIdString: jest.fn(async (id: string) => {
		if (id !== DEAL_ID) {
			throw new NotFoundException('The requested record was not found');
		}
		return { id, organizationId: 'org-1', title: 'Renewal' };
	}),
	find: jest.fn().mockResolvedValue([{ id: DEAL_ID, organizationId: 'org-1' }])
});

describe('DealCommentAccessPolicy: who may read and write the comments of a deal', () => {
	afterEach(() => jest.restoreAllMocks());

	it('is discovered as the policy of the deal’s comments', () => {
		const policy = new DealCommentAccessPolicy(dealService() as never);

		expect(new Reflector().get(COMMENT_PARENT_ACCESS_POLICY, DealCommentAccessPolicy)).toBe(true);
		expect(policy.entity).toBe(BaseEntityEnum.Deal);
	});

	describe('through the comment access service', () => {
		const accessOf = () => {
			const deals = dealService();
			const service = new CommentParentAccessService();
			service.register(new DealCommentAccessPolicy(deals as never));
			return { service, deals };
		};

		it.each(['read', 'write'] as const)('lets a caller who may view the deal %s its comments', async (action) => {
			holding(PermissionsEnum.VIEW_SALES_PIPELINES);
			const { service, deals } = accessOf();

			await expect(service.assertMay(action, BaseEntityEnum.Deal, DEAL_ID)).resolves.toEqual({
				id: DEAL_ID,
				organizationId: 'org-1'
			});
			// The service's own tenant- and organization-scoped finder, with no option that widens it.
			expect(deals.findOneByIdString).toHaveBeenCalledWith(DEAL_ID);
		});

		it.each(['read', 'write'] as const)('refuses a caller without that permission a %s', async (action) => {
			holding(PermissionsEnum.ORG_CONTACT_VIEW, PermissionsEnum.ORG_CONTACT_EDIT);
			const { service, deals } = accessOf();

			await expect(service.assertMay(action, BaseEntityEnum.Deal, DEAL_ID)).rejects.toBeInstanceOf(
				ForbiddenException
			);
			expect(deals.findOneByIdString).not.toHaveBeenCalled();
		});

		it.each(['read', 'write'] as const)(
			'answers a %s of a deal the caller cannot reach as a missing one',
			async (action) => {
				holding(PermissionsEnum.VIEW_SALES_PIPELINES);
				const { service } = accessOf();

				await expect(service.assertMay(action, BaseEntityEnum.Deal, OTHER_DEAL_ID)).rejects.toBeInstanceOf(
					NotFoundException
				);
			}
		);
	});

	it('answers a deal without an organization as one of the whole tenant', async () => {
		const findOneByIdString = jest.fn().mockResolvedValue({ id: DEAL_ID, organizationId: null });

		await expect(
			new DealCommentAccessPolicy({ findOneByIdString } as never).findAccessibleParent(DEAL_ID)
		).resolves.toEqual({ id: DEAL_ID, organizationId: null });
	});

	it('lets any other failure through rather than reading it as a missing deal', async () => {
		const failure = new Error('connection lost');
		const findOneByIdString = jest.fn().mockRejectedValue(failure);

		await expect(
			new DealCommentAccessPolicy({ findOneByIdString } as never).findAccessibleParent(DEAL_ID)
		).rejects.toBe(failure);
	});

	it('answers the reachable deals of many ids in one tenant-scoped read', async () => {
		const deals = dealService();
		const policy = new DealCommentAccessPolicy(deals as never);

		await expect(policy.findAccessibleParents([DEAL_ID, OTHER_DEAL_ID])).resolves.toEqual([
			{ id: DEAL_ID, organizationId: 'org-1' }
		]);
		expect(deals.find).toHaveBeenCalledTimes(1);
		expect(deals.find.mock.calls[0][0]).toMatchObject({ select: { id: true, organizationId: true } });

		await expect(policy.findAccessibleParents([])).resolves.toEqual([]);
		expect(deals.find).toHaveBeenCalledTimes(1);
	});
});
