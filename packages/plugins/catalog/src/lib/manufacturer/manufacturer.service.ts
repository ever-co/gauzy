import { BadRequestException, Injectable } from '@nestjs/common';
import { ID } from '@gauzy/contracts';
import { RequestContext } from '@gauzy/core';
import { ItemManufacturerPart } from '../item-manufacturer-part/item-manufacturer-part.entity';
import { optionalText } from '../shared/organization-record.rules';
import { OrganizationRecordService } from '../shared/organization-record.service';
import { UpdateManufacturerDTO } from './dto';
import { Manufacturer } from './manufacturer.entity';
import { MikroOrmManufacturerRepository } from './repository/mikro-orm-manufacturer.repository';
import { TypeOrmManufacturerRepository } from './repository/type-orm-manufacturer.repository';

/** The manufacturers of an organization, each known by a short name, with their logo. */
@Injectable()
export class ManufacturerService extends OrganizationRecordService<Manufacturer, UpdateManufacturerDTO> {
	protected readonly noun = 'manufacturer';
	protected readonly codeMember = 'shortName' as const;
	protected override readonly codeName = 'short name';

	constructor(
		readonly typeOrmManufacturerRepository: TypeOrmManufacturerRepository,
		readonly mikroOrmManufacturerRepository: MikroOrmManufacturerRepository
	) {
		super(typeOrmManufacturerRepository, mikroOrmManufacturerRepository);
	}

	protected async checkedMembers(input: UpdateManufacturerDTO, organizationId: ID): Promise<Partial<Manufacturer>> {
		return {
			fullName: optionalText(input.fullName),
			website: optionalText(input.website),
			countryCode: optionalText(input.countryCode),
			logoId: await this.checkedLogo(input.logoId, organizationId)
		};
	}

	/**
	 * A manufacturer whose part numbers are on record stays: documents show them, and the item search finds items by
	 * them. The foreign key counts retired part numbers too, so they hold a manufacturer that is to be deleted.
	 */
	protected async assertUnused(manufacturer: Manufacturer, { retired }: { retired: boolean }): Promise<void> {
		const parts = await this.typeOrmManufacturerRepository.manager.count(ItemManufacturerPart, {
			where: { manufacturerId: manufacturer.id, tenantId: RequestContext.currentTenantId() },
			withDeleted: retired
		});

		if (parts) {
			throw new BadRequestException(
				`The manufacturer "${manufacturer.shortName}" is named by ${parts} part number(s) of items. ` +
					'Remove them first.'
			);
		}
	}
}
