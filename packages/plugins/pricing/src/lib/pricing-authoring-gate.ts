import { BadRequestException, Injectable } from '@nestjs/common';
import { EntityManager, FindOptionsWhere } from 'typeorm';
import { FeatureEnum, ID } from '@gauzy/contracts';
import { FeatureService, Organization, RequestContext } from '@gauzy/core';
import { PricingFeatures } from './pricing.features';

/** The members of a written price or list that the finer pricing codes govern, as the caller stated them. */
export interface IPricingAuthoring {
	readonly currency?: unknown;
	readonly minQuantity?: unknown;
	readonly maxQuantity?: unknown;
}

/**
 * The finer pricing codes, read where a price or a list is written.
 *
 * A quantity tier and a foreign currency are shapes of a price rather than routes, so their codes are read by
 * the price services on a write: a price that states a quantity bound needs `FEATURE_PRICE_TIERS`, and a price
 * or a list that states another currency than the organization's needs `FEATURE_MULTI_CURRENCY`. A write that
 * leaves those members out is not checked, so a status or amount change of a row that already exists goes
 * through. Reads and price resolution read neither code: a cart, an order or a subscription prices as before.
 *
 * Both codes, and the currency a write is compared with, are the organization's that owns the row. A tenant
 * administrator reaches every organization of the tenant, so the row written can belong to another organization
 * than the one selected on the request.
 */
@Injectable()
export class PricingAuthoringGate {
	constructor(private readonly featureService: FeatureService) {}

	/**
	 * @param written The price as the caller stated it.
	 * @param organizationId The organization that owns the price.
	 * @throws BadRequestException `PRICE_TIERS_DISABLED` when it states a quantity bound while the code is off.
	 */
	async assertTiersAllowed(written: IPricingAuthoring, organizationId: ID): Promise<void> {
		if (!statesQuantityBound(written)) {
			return;
		}
		if (await this.isEnabledFor(PricingFeatures.PRICE_TIERS, organizationId)) {
			return;
		}
		throw new BadRequestException(
			'PRICE_TIERS_DISABLED: a price with minQuantity or maxQuantity is a quantity tier, and ' +
				`${PricingFeatures.PRICE_TIERS} is off for this organization. Switch it on, or state the price without a band.`
		);
	}

	/**
	 * @param written The price or list as the caller stated it.
	 * @param organizationId The organization that owns the price or list.
	 * @param manager The manager the caller's own tables are read through, to read that organization's currency.
	 * @throws BadRequestException `PRICE_CURRENCY_DISABLED` when it states another currency than the
	 * organization's while the code is off.
	 */
	async assertCurrencyAllowed(written: IPricingAuthoring, organizationId: ID, manager: EntityManager): Promise<void> {
		const currency = upperCased(written.currency);
		if (!currency) {
			return;
		}
		const organizationCurrency = await this.organizationCurrency(manager, organizationId);
		const isForeign = Boolean(organizationCurrency) && currency !== organizationCurrency;
		if (!isForeign) {
			return;
		}
		if (await this.isEnabledFor(PricingFeatures.MULTI_CURRENCY, organizationId)) {
			return;
		}
		throw new BadRequestException(
			`PRICE_CURRENCY_DISABLED: ${currency} is not the organization's currency (${organizationCurrency}), and ` +
				`${PricingFeatures.MULTI_CURRENCY} is off for this organization. Switch it on, or price in ${organizationCurrency}.`
		);
	}

	private async isEnabledFor(flag: FeatureEnum, organizationId: ID): Promise<boolean> {
		return await this.featureService.isFeatureEnabledIn(flag, {
			tenantId: RequestContext.currentTenantId(),
			organizationId
		});
	}

	private async organizationCurrency(manager: EntityManager, organizationId: ID): Promise<string> {
		const where: FindOptionsWhere<Organization> = {
			id: organizationId,
			tenantId: RequestContext.currentTenantId()
		};
		const organization = await manager.findOne(Organization, { where });
		return upperCased(organization?.currency);
	}
}

/** Whether the caller stated a lower or an upper bound of a quantity band. */
function statesQuantityBound(written: IPricingAuthoring): boolean {
	const statesLowerBound = written.minQuantity !== undefined && written.minQuantity !== null;
	const statesUpperBound = written.maxQuantity !== undefined && written.maxQuantity !== null;
	return statesLowerBound || statesUpperBound;
}

/** A currency code trimmed and upper-cased, or the empty string when none is stated. */
function upperCased(currency: unknown): string {
	if (typeof currency !== 'string') {
		return '';
	}
	return currency.trim().toUpperCase();
}
