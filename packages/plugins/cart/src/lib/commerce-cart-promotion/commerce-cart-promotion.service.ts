import { BadRequestException, Injectable } from '@nestjs/common';
import { DeepPartial, FindOptionsWhere, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ID } from '@gauzy/contracts';
import { RequestContext, assertPlainReferencesNotForeign } from '@gauzy/core';
import { CART_PROMOTION_REFERENCES } from '../cart.references';
import { CommerceCartPromotion } from './commerce-cart-promotion.entity';
import { TypeOrmCommerceCartPromotionRepository } from './repository/type-orm-commerce-cart-promotion.repository';
import { MikroOrmCommerceCartPromotionRepository } from './repository/mikro-orm-commerce-cart-promotion.repository';
import { CartCrudService } from '../cart-crud.service';

/**
 * The promotions applied to a cart, as snapshots.
 *
 * The discount an applied promotion produced is computed by the promotion engine and recorded on the
 * snapshot row. This service keeps the snapshot set consistent with the cart: the cart's recalculation
 * rebuilds it rather than appending to it, so a promotion that has stopped matching cannot leave a
 * stale discount behind.
 *
 * Every write of a snapshot — the `/cart-promotions` routes and the cart's apply verb on both protocols —
 * passes through `create` and `update` below, where its promotion and coupon are held to the caller's
 * tenant (`cart.references.ts`).
 */
@Injectable()
export class CommerceCartPromotionService extends CartCrudService<CommerceCartPromotion> {
	constructor(
		readonly typeOrmCommerceCartPromotionRepository: TypeOrmCommerceCartPromotionRepository,
		readonly mikroOrmCommerceCartPromotionRepository: MikroOrmCommerceCartPromotionRepository
	) {
		super(typeOrmCommerceCartPromotionRepository, mikroOrmCommerceCartPromotionRepository);
	}

	/**
	 * Refuses a snapshot, or a change to one, that names a promotion or coupon of another tenant.
	 *
	 * `create` and `update` run it; the cart's own verbs run it as well, before they spend the cart's version or
	 * replace anything, so a refused write leaves the cart exactly as it was.
	 *
	 * @param payload The snapshot, or the change set, about to be written.
	 * @throws ForbiddenException when a reference names a row of another tenant.
	 */
	public async assertReferences(payload: object): Promise<void> {
		await assertPlainReferencesNotForeign(
			this.typeOrmCommerceCartPromotionRepository.manager,
			payload,
			CART_PROMOTION_REFERENCES,
			RequestContext.currentTenantId()
		);
	}

	/**
	 * Refuses a coupon that is not the caller's organization's coupon of the promotion it is recorded under.
	 *
	 * The redemptions of a coupon are counted by this id, so a cart naming another promotion's coupon would spend that
	 * coupon's uses. A cart that names none, and an installation that maps no coupons, are not checked.
	 *
	 * @param couponId The coupon the caller stated, if any.
	 * @param promotionId The promotion the engine granted.
	 * @throws BadRequestException `CART_PROMOTION_COUPON_MISMATCH` when the coupon is not one of that promotion.
	 */
	public async assertCouponOfPromotion(couponId: ID | null | undefined, promotionId: ID): Promise<void> {
		if (!couponId) {
			return;
		}

		const { manager } = this.typeOrmCommerceCartPromotionRepository;

		if (!manager.connection.hasMetadata(CART_PROMOTION_REFERENCES.couponId)) {
			return;
		}

		const { target } = manager.connection.getMetadata(CART_PROMOTION_REFERENCES.couponId);
		const tenantId = RequestContext.currentTenantId();
		const organizationId = RequestContext.currentOrganizationId();
		const matching = await manager.countBy(target, {
			id: couponId,
			promotionId,
			...(tenantId ? { tenantId } : {}),
			...(organizationId ? { organizationId } : {})
		});

		if (matching === 0) {
			throw new BadRequestException({
				message: 'CART_PROMOTION_COUPON_MISMATCH: the coupon is not one of the promotion being applied.',
				code: 'CART_PROMOTION_COUPON_MISMATCH',
				details: { couponId, promotionId }
			});
		}
	}

	/**
	 * Records an applied promotion, refusing a promotion or coupon of another tenant.
	 *
	 * **The organization is the request's when the payload states none (R2-G19).** The GraphQL inputs declare
	 * no organization, and the tenant-aware base stamps the tenant only, so a row written over GraphQL had
	 * `organizationId = NULL` and every organization-scoped read missed it. A stated organization is kept (REST
	 * states it, validated against the caller).
	 *
	 * @param entity The snapshot to create.
	 * @returns The created snapshot.
	 */
	public async create(entity: DeepPartial<CommerceCartPromotion>): Promise<CommerceCartPromotion> {
		await this.assertReferences(entity);

		return super.create({
			...entity,
			organizationId: entity.organizationId ?? RequestContext.currentOrganizationId() ?? undefined
		} as DeepPartial<CommerceCartPromotion>);
	}

	/**
	 * Changes a snapshot, refusing a change that points it at a promotion or coupon of another tenant.
	 *
	 * @param id The snapshot, or the conditions that select the snapshots to change.
	 * @param partialEntity The fields to change.
	 * @returns The update result, as the base class answers it.
	 */
	public async update(
		id: ID | FindOptionsWhere<CommerceCartPromotion>,
		partialEntity: QueryDeepPartialEntity<CommerceCartPromotion>
	): Promise<CommerceCartPromotion | UpdateResult> {
		await this.assertReferences(partialEntity);

		return super.update(id, partialEntity);
	}
}
