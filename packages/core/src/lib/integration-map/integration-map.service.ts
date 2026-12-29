import { Injectable } from '@nestjs/common';
import { FindOptionsWhere } from 'typeorm';
import { ID, IntegrationEntity } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { assertPlainReferencesNotForeign, TenantAwareCrudService } from '../core/crud';
import { IntegrationMap } from './integration-map.entity';
import { TypeOrmIntegrationMapRepository } from './repository/type-orm-integration-map.repository';
import { MikroOrmIntegrationMapRepository } from './repository/mikro-orm-integration-map.repository';

/** The table of the row a map names, for the kinds of map a webhook or a background sync writes through. */
const MAPPED_TABLES: Partial<Record<IntegrationEntity, string>> = {
	[IntegrationEntity.ISSUE]: 'task',
	[IntegrationEntity.TASK]: 'task',
	[IntegrationEntity.LABEL]: 'tag',
	[IntegrationEntity.PROJECT]: 'organization_project'
};

@Injectable()
export class IntegrationMapService extends TenantAwareCrudService<IntegrationMap> {
	constructor(
		typeOrmIntegrationMapRepository: TypeOrmIntegrationMapRepository,
		mikroOrmIntegrationMapRepository: MikroOrmIntegrationMapRepository
	) {
		super(typeOrmIntegrationMapRepository, mikroOrmIntegrationMapRepository);
	}

	/**
	 * Finds the first map that matches, and refuses one whose `gauzyId` names a row of another tenant.
	 *
	 * @param options - The conditions the map must match.
	 * @returns The map.
	 */
	public async findOneByWhereOptions(options: FindOptionsWhere<IntegrationMap>): Promise<IntegrationMap> {
		const integrationMap = await super.findOneByWhereOptions(options);
		await this.assertMappedRowNotForeign(integrationMap, integrationMap.tenantId ?? (options.tenantId as ID));
		return integrationMap;
	}

	/**
	 * With a user in the request, the service of the mapped row scopes its own reads and writes to the user's tenant.
	 * A webhook or a background sync has no user, so those reads are not scoped: the map is held to its own tenant here.
	 */
	private async assertMappedRowNotForeign(integrationMap: IntegrationMap, tenantId: ID): Promise<void> {
		if (RequestContext.currentTenantId()) {
			return;
		}

		const table = MAPPED_TABLES[integrationMap.entity];
		if (!table) {
			return;
		}

		await assertPlainReferencesNotForeign(
			this.typeOrmRepository.manager,
			integrationMap,
			{ gauzyId: table },
			tenantId
		);
	}
}
