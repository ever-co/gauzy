import { Injectable } from '@nestjs/common';
import { ID } from '@gauzy/contracts';
import { Product, RequestContext } from '@gauzy/core';
import { optionalText, requiredText } from '../shared/organization-record.rules';
import { OrganizationRecordService } from '../shared/organization-record.service';
import { ITranslated } from '../shared/translations';
import { BrandTranslation } from './brand-translation.entity';
import { Brand } from './brand.entity';
import { UpdateBrandDTO } from './dto';
import { MikroOrmBrandRepository } from './repository/mikro-orm-brand.repository';
import { TypeOrmBrandRepository } from './repository/type-orm-brand.repository';

/**
 * The brands of an organization, with their logo and their name and description per language.
 *
 * An item has at most one brand, which its own `brandId` column holds. Deleting a brand therefore leaves its items
 * without one.
 */
@Injectable()
export class BrandService extends OrganizationRecordService<Brand, UpdateBrandDTO> {
	protected readonly noun = 'brand';
	protected readonly codeMember = 'code' as const;
	protected override readonly translated: ITranslated<BrandTranslation> = {
		entity: BrandTranslation,
		required: 'name',
		optional: ['description']
	};

	constructor(
		readonly typeOrmBrandRepository: TypeOrmBrandRepository,
		readonly mikroOrmBrandRepository: MikroOrmBrandRepository
	) {
		super(typeOrmBrandRepository, mikroOrmBrandRepository);
	}

	protected async checkedMembers(input: UpdateBrandDTO, organizationId: ID, stored?: Brand): Promise<Partial<Brand>> {
		return {
			name: stored && input.name === undefined ? undefined : requiredText(input.name, 'name of the brand'),
			description: optionalText(input.description),
			website: optionalText(input.website),
			logoId: await this.checkedLogo(input.logoId, organizationId)
		};
	}

	/** A brand can always go: its items stay, without a brand. */
	protected async assertUnused(): Promise<void> {
		return undefined;
	}

	protected override async releaseReferences(brand: Brand): Promise<void> {
		await this.typeOrmBrandRepository.manager.update(
			Product,
			{ brandId: brand.id, tenantId: RequestContext.currentTenantId() },
			{ brandId: null }
		);
	}
}
