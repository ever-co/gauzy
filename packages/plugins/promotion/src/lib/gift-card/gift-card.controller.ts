import {
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	HttpStatus,
	Param,
	Post,
	Put,
	Query,
	UseGuards,
	UsePipes
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import {
	AbstractValidationPipe,
	CrudController,
	FeatureFlagGuard,
	Permissions,
	PermissionGuard,
	TenantOrganizationBaseDTO,
	TenantPermissionGuard,
	UseValidationPipe,
	UUIDValidationPipe
} from '@gauzy/core';
import { FeatureFlag } from '@gauzy/common';
import { GiftCard } from './gift-card.entity';
import { GiftCardService } from './gift-card.service';
import { CreateGiftCardDTO, GiftCardBalanceDTO, UpdateGiftCardDTO } from './dto';
import { GiftCardStatus, IGiftCard } from '../promotion.types';
import { PromotionPermission } from '../promotion.permissions';
import { PromotionFeatures } from '../promotion.features';
import { CouponService, DEFAULT_COUPON_FORMAT } from '../coupon/coupon.service';

/**
 * The gift-card resource: a stored-value instrument and the four movements it accepts.
 *
 * A card is a liability, which is why issuing it is a permission of its own rather than one more
 * thing an editor may do. Spending it, returning value to it, correcting it and withdrawing it are
 * four different facts and each has its own route, because they are recorded differently in the
 * card's ledger: a redemption is negative, a refund gives value back, an adjustment is a manual
 * correction in either direction that has to carry its reason, and a cancellation keeps the ledger
 * while taking the card out of circulation.
 *
 * `balance` is the one route that takes a code rather than an identifier: from the query on `GET`, or
 * from the body on `POST`, which keeps the code and the pin out of the URL. It exists for the caller
 * who holds a card and not its id — a customer, or an agent on the phone — and it is answered from
 * the ledger, so the figure it reports is the one the card would actually spend. The optional `pin`
 * is the second factor a card may carry; it is compared where it is stored, never read back here.
 *
 * Every route answers `404` while `FEATURE_GIFT_CARDS` is off for the tenant.
 */
@ApiTags('GiftCard')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(PromotionFeatures.GIFT_CARDS)
@Permissions(PromotionPermission.GIFT_CARDS_VIEW as PermissionsEnum)
@Controller('/gift-cards')
export class GiftCardController extends CrudController<GiftCard> {
	/**
	 * @param giftCardService The card service.
	 * @param couponService The platform's code generator, which mints the code of a card issued without one (the
	 * GraphQL `issueGiftCard` uses the same generator and format). Always injected by the module; optional in the
	 * signature only so suites that build the controller by hand keep compiling.
	 */
	constructor(
		private readonly giftCardService: GiftCardService,
		private readonly couponService?: CouponService
	) {
		super(giftCardService);
	}

	/**
	 * Issues a card.
	 *
	 * The face value is credited as the card's first ledger row, so a balance always has a
	 * provenance. Issuing is granted separately from editing, because every card issued is money the
	 * business owes.
	 *
	 * A body without a `code` (or with a blank one) is given one from the platform's code generator, in the
	 * format `issueGiftCard` mints it in: the column is not nullable, and such a body used to fail on the
	 * database constraint (review R2-G30). The `pin` is stored as its digest by the service.
	 *
	 * @param entity The card to issue.
	 * @returns The issued card.
	 */
	@ApiOperation({ summary: 'Issue a gift card' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'Gift card issued' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The face value is not positive' })
	@Permissions(PromotionPermission.GIFT_CARDS_ISSUE as PermissionsEnum)
	@Post()
	@UseValidationPipe({ transform: true, whitelist: true })
	async create(@Body() entity: CreateGiftCardDTO): Promise<IGiftCard> {
		const code = entity?.code?.trim() ? entity.code : this.couponService?.generateCode(DEFAULT_COUPON_FORMAT);

		return this.giftCardService.issue({ ...entity, code } as never);
	}

	/**
	 * Reads the balance of a card from its code, for a caller who holds the card and not its id.
	 *
	 * @param query The code presented, and the pin when the card carries one.
	 * @returns The balance, the currency and the status of the card.
	 */
	@ApiOperation({ summary: 'Read a gift card balance by code' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Balance retrieved' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'No card carries that code' })
	@Permissions(PromotionPermission.GIFT_CARDS_VIEW as PermissionsEnum)
	@Get('balance')
	async balance(
		@Query() query: { code: string; pin?: string }
	): Promise<{ balance: string; currency: string; status: GiftCardStatus }> {
		return this.giftCardService.balanceByCode(query?.code, query?.pin);
	}

	/**
	 * Reads the balance of a card from its code, the code and the PIN sent in the body.
	 *
	 * The same lookup as `GET /gift-cards/balance`, under the same guards, grant and feature flag. A query string is
	 * kept by access logs, proxies and browser history, so a caller holding a redeemable code and its second factor
	 * sends them here; the GET stays for the callers that use it.
	 *
	 * @param body The code presented, and the pin when the card carries one.
	 * @returns The balance, the currency and the status of the card.
	 */
	@ApiOperation({ summary: 'Read a gift card balance by code, sent in the request body' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Balance retrieved' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'No code, or a missing or wrong PIN' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'No card carries that code' })
	@Permissions(PromotionPermission.GIFT_CARDS_VIEW as PermissionsEnum)
	@Post('balance')
	@HttpCode(HttpStatus.OK)
	@UseValidationPipe({ transform: true, whitelist: true })
	async balanceFromBody(
		@Body() body: GiftCardBalanceDTO
	): Promise<{ balance: string; currency: string; status: GiftCardStatus }> {
		return this.giftCardService.balanceByCode(body.code, body.pin);
	}

	/**
	 * Changes a card's expiry, holder or metadata. The balance is not editable here: it is what the
	 * ledger says it is, and the adjustment route is the way to correct it.
	 *
	 * @param id The card to change.
	 * @param entity The fields to change.
	 * @returns The stored card.
	 */
	@ApiOperation({ summary: 'Update a gift card' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Gift card updated' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Gift card not found' })
	@Permissions(PromotionPermission.GIFT_CARDS_EDIT as PermissionsEnum)
	@Put(':id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async update(@Param('id', UUIDValidationPipe) id: string, @Body() entity: UpdateGiftCardDTO): Promise<IGiftCard> {
		await this.giftCardService.update(id, entity as never);

		return this.giftCardService.findCardOrFail(id);
	}

	/**
	 * Deletes a card. The card's ledger is kept, so a deleted card can still be explained.
	 *
	 * @param id The card to delete.
	 * @returns The result of the deletion.
	 */
	@ApiOperation({ summary: 'Delete a gift card' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Gift card deleted' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Gift card not found' })
	@Permissions(PromotionPermission.GIFT_CARDS_EDIT as PermissionsEnum)
	@Delete(':id')
	async delete(@Param('id', UUIDValidationPipe) id: string): Promise<unknown> {
		return super.delete(id);
	}

	/**
	 * Spends part of a card's balance against an order.
	 *
	 * The amount applied is the smallest of what was asked for, the balance the ledger holds, and what
	 * the order still owes — a card never overpays an order and never spends more than it carries.
	 *
	 * @param id The card to spend.
	 * @param body The amount requested and the order it is spent against.
	 * @returns The card after the redemption and the amount actually applied.
	 */
	@ApiOperation({ summary: 'Redeem a gift card against an order' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Gift card redeemed' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The card is not redeemable' })
	@Permissions(PromotionPermission.GIFT_CARDS_EDIT as PermissionsEnum)
	@Post(':id/redeem')
	@HttpCode(HttpStatus.OK)
	async redeem(
		@Param('id', UUIDValidationPipe) id: string,
		@Body() body: { amount: string; orderId?: ID; orderCurrency?: string; outstanding?: string }
	): Promise<{ card: IGiftCard; applied: string }> {
		return this.giftCardService.redeem(id, body?.amount, body);
	}

	/**
	 * Returns value to a card, on a refund that was paid back onto it.
	 *
	 * @param id The card to credit.
	 * @param body The amount to return and the order it came from.
	 * @returns The card after the refund and the amount actually returned.
	 */
	@ApiOperation({ summary: 'Refund value back onto a gift card' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Gift card refunded' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The refund is not applicable' })
	@Permissions(PromotionPermission.GIFT_CARDS_EDIT as PermissionsEnum)
	@Post(':id/refund')
	@HttpCode(HttpStatus.OK)
	async refund(
		@Param('id', UUIDValidationPipe) id: string,
		@Body() body: { amount: string; orderId?: ID; note?: string }
	): Promise<{ card: IGiftCard; applied: string }> {
		return this.giftCardService.refund(id, body?.amount, body);
	}

	/**
	 * Corrects a card's balance by hand, in either direction.
	 *
	 * The note is required by the service: an adjustment without a reason is indistinguishable from a
	 * defect, and the ledger row it writes is the only place the correction will ever be explained.
	 *
	 * @param id The card to correct.
	 * @param body The signed amount and the reason for it.
	 * @returns The card after the correction and the amount actually applied.
	 */
	@ApiOperation({ summary: 'Adjust a gift card balance' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Gift card adjusted' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The adjustment carries no reason' })
	@Permissions(PromotionPermission.GIFT_CARDS_EDIT as PermissionsEnum)
	@Post(':id/adjust')
	@HttpCode(HttpStatus.OK)
	async adjust(
		@Param('id', UUIDValidationPipe) id: string,
		@Body() body: { amount: string; note: string }
	): Promise<{ card: IGiftCard; applied: string }> {
		return this.giftCardService.adjust(id, body?.amount, body?.note);
	}

	/**
	 * Withdraws a card from circulation.
	 *
	 * The card is canceled rather than deleted, and its ledger is left intact: the money that was
	 * spent with it, and the balance that was forfeited, are facts the books have to keep.
	 *
	 * @param id The card to cancel.
	 * @param body The reason the card is being withdrawn.
	 * @returns The canceled card.
	 */
	@ApiOperation({ summary: 'Cancel a gift card' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Gift card canceled' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Gift card not found' })
	@Permissions(PromotionPermission.GIFT_CARDS_EDIT as PermissionsEnum)
	@Post(':id/cancel')
	@HttpCode(HttpStatus.OK)
	async cancel(
		@Param('id', UUIDValidationPipe) id: string,
		@Body() body: { reason?: string }
	): Promise<IGiftCard> {
		return this.giftCardService.cancel(id, body?.reason);
	}

	/**
	 * Soft deletes a gift card.
	 *
	 * The route belongs to `CrudController`, which declares it with no `@Permissions` metadata at
	 * all, so `PermissionGuard` answers `true` to that empty metadata (`permission.guard.ts`, the
	 * `isEmpty` return) and only the class-level view grant was left in front of it. The override
	 * exists only to state the destructive grant the route needs, `GIFT_CARDS_EDIT`: the plugin
	 * declares no `GIFT_CARDS_DELETE`, and withdrawing a card from circulation is what its edit
	 * grant already covers.
	 *
	 * @param id The card to soft delete.
	 * @returns The soft-deleted card.
	 */
	@ApiOperation({ summary: 'Soft delete a gift card' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Gift card soft deleted' })
	@Permissions(PromotionPermission.GIFT_CARDS_EDIT as PermissionsEnum)
	@Delete(':id/soft')
	@HttpCode(HttpStatus.ACCEPTED)
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRemove(@Param('id', UUIDValidationPipe) id: string, ...options: any[]): Promise<any> {
		return await super.softRemove(id, ...options);
	}

	/**
	 * Restores a soft-deleted gift card.
	 *
	 * The route belongs to `CrudController`, which declares it with no `@Permissions` metadata at
	 * all, so `PermissionGuard` answers `true` to that empty metadata (`permission.guard.ts`, the
	 * `isEmpty` return) and only the class-level view grant was left in front of it. The override
	 * exists only to state the destructive grant the route needs, `GIFT_CARDS_EDIT`, because
	 * restoring a card puts a liability that was written off back into circulation.
	 *
	 * @param id The card to restore.
	 * @returns The restored card.
	 */
	@ApiOperation({ summary: 'Restore a soft-deleted gift card' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Gift card restored' })
	@Permissions(PromotionPermission.GIFT_CARDS_EDIT as PermissionsEnum)
	@Put(':id/recover')
	@HttpCode(HttpStatus.ACCEPTED)
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRecover(@Param('id', UUIDValidationPipe) id: string, ...options: any[]): Promise<any> {
		return await super.softRecover(id, ...options);
	}
}
