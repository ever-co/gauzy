import { MultiORMEnum, RequestContext } from '@gauzy/core';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { IPluginSource } from '../../shared/models/plugin-source.model';
import { PluginSource } from '../entities/plugin-source.entity';
import { MikroOrmPluginSourceRepository } from '../repositories/mikro-orm-plugin-source.repository';
import { TypeOrmPluginSourceRepository } from '../repositories/type-orm-plugin-source.repository';
import { ID, PluginSourceType } from '@gauzy/contracts';
import { RegistryTenantAwareCrudService } from './registry-crud.service';
import { ownedSourceRow, sourceRowChanges } from './plugin-source-rows';

@Injectable()
export class PluginSourceService extends RegistryTenantAwareCrudService<PluginSource> {
	constructor(
		public readonly typeOrmPluginSourceRepository: TypeOrmPluginSourceRepository,
		public readonly mikroOrmPluginSourceRepository: MikroOrmPluginSourceRepository
	) {
		super(typeOrmPluginSourceRepository, mikroOrmPluginSourceRepository);
	}

	/**
	 * Off: the sources of a plugin are the plugin store's catalogue, which every organization of the tenant browses,
	 * installs from and verifies, although each row is stored with the organization of the publisher who uploaded
	 * it. Writes keep the checks the registry already makes; they are not narrowed here.
	 *
	 * @returns False.
	 */
	protected override appliesOrganizationBoundary(): boolean {
		return false;
	}

	public async saveSources(sources: PluginSource[]): Promise<IPluginSource[]> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const em = this.mikroOrmPluginSourceRepository.getEntityManager();
				sources.forEach((s) => em.persist(s));
				await em.flush();
				return sources;
			}
			case MultiORMEnum.TypeORM:
			default:
				return this.typeOrmPluginSourceRepository.save(sources);
		}
	}

	/**
	 * Creates and saves multiple plugin source entities.
	 *
	 * @param {IPluginSource[]} sources - The source data array.
	 * @returns {Promise<IPluginSource[]>} - The created plugin sources.
	 * @throws {BadRequestException} - If source data is missing.
	 */
	public async createSources(sources: IPluginSource[]): Promise<IPluginSource[]> {
		if (!sources || !Array.isArray(sources) || sources.length === 0) {
			throw new BadRequestException('Source data array is required and must not be empty.');
		}
		// New rows of the caller's tenant; the version that is created next links them (see ownedSourceRow)
		const owner = {
			tenantId: RequestContext.currentTenantId(),
			organizationId: RequestContext.currentOrganizationId() ?? undefined
		};
		const data = sources.map((source) => Object.assign(new PluginSource(), ownedSourceRow(source, owner)));
		return this.saveSources(data);
	}

	/**
	 * Updates a plugin source using the source service
	 *
	 * @param data - Source data to update
	 * @param pluginId - ID of the plugin
	 * @throws NotFoundException if source is not found
	 */
	public async updateSource(data: Partial<IPluginSource>, versionId: ID): Promise<void> {
		if (!data || !data.id) {
			throw new BadRequestException('Source data and ID are required');
		}

		const found = await this.findOneOrFailByWhereOptions({
			versionId,
			id: data.id
		});

		if (!found.success) {
			throw new NotFoundException(`Source with ID ${data.id} not found for version ${versionId}`);
		}

		const isUploaded = data.type === PluginSourceType.GAUZY;
		if (isUploaded && !data.fileKey && found.record?.type !== PluginSourceType.GAUZY) {
			throw new BadRequestException(`Upload the plugin file to make source ${data.id} an uploaded one`);
		}

		const source: Partial<IPluginSource> = {
			type: data.type,
			architecture: data.architecture,
			operatingSystem: data.operatingSystem,
			...(data.type === PluginSourceType.CDN && {
				url: data.url,
				integrity: data.integrity,
				crossOrigin: data.crossOrigin
			}),
			...(data.type === PluginSourceType.NPM && {
				registry: data.registry,
				name: data.name,
				scope: data.scope,
				private: data.private
			}),
			...(isUploaded && sourceRowChanges(data))
		};

		await this.update(data.id, source);
	}
}
