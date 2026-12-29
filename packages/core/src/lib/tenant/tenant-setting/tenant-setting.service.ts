import {
	BadRequestException,
	ForbiddenException,
	HttpException,
	HttpStatus,
	Inject,
	Injectable,
	NotFoundException,
	Optional
} from '@nestjs/common';
import { DeleteResult, FindManyOptions, FindOptionsWhere, In, IsNull, SaveOptions, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { FindOptions } from '@mikro-orm/core';
import { indexBy, keys, object, pluck } from 'underscore';
import { S3Client, CreateBucketCommand, CreateBucketCommandInput, CreateBucketCommandOutput } from '@aws-sdk/client-s3';
import { ID, ITenantSetting, IWasabiFileStorageProviderConfig } from '@gauzy/contracts';
import { assertPlainReferencesNotForeign, TenantAwareCrudService } from './../../core/crud';
import { IFindOneOptions, IPartialEntity } from '../../core/crud/icrud.service';
import { toMikroOrmRow } from '../../core/crud/mikro-orm-insert.helper';
import { refusalForStorageEndpoint, tenantStorageHttpsAgent } from '../../core/file-storage/storage-endpoint-policy';
import { LegacyFindOneOptions, MultiORMEnum, parseTypeORMFindToMikroOrm } from '../../core/utils';
import { RequestContext } from '../../core/context';
import { Tenant } from '../../core/entities/internal';
import { SettingScope } from '../../core/enums/kernel-extension.enums';
import { PluginSettingRegistry } from '../../plugin-contributions/plugin-contribution.registry';
import { mayWriteGlobalSettings, OPERATOR_USER_IDS_ENV } from './global-setting-writer';
import { assertMayWriteTenantSettings } from './operator-only-tenant-settings';
import {
	assertNotEnforced,
	IInheritedSetting,
	ISettingInheritance,
	ISettingOrganization,
	SETTING_INHERITANCE
} from './setting-inheritance';
import {
	ancestorSettingLevels,
	channelSettingLevel,
	emptySettingLevels,
	globalSettingLevel,
	IResolvedSetting,
	ISettingResolveOptions,
	ISettingLevelValue,
	organizationSettingLevel,
	pickSettingLevel,
	SettingLevels,
	settingLevelValues,
	SettingSource,
	tenantSettingLevel
} from './setting-resolution';
import { TenantSetting } from './tenant-setting.entity';
import { TypeOrmTenantSettingRepository } from './repository/type-orm-tenant-setting.repository';
import { MikroOrmTenantSettingRepository } from './repository/mikro-orm-tenant-setting.repository';

@Injectable()
export class TenantSettingService extends TenantAwareCrudService<TenantSetting> {
	constructor(
		typeOrmTenantSettingRepository: TypeOrmTenantSettingRepository,
		mikroOrmTenantSettingRepository: MikroOrmTenantSettingRepository,
		@Optional() private readonly pluginSettingRegistry?: PluginSettingRegistry,
		@Optional() @Inject(SETTING_INHERITANCE) private readonly settingInheritance?: ISettingInheritance
	) {
		super(typeOrmTenantSettingRepository, mikroOrmTenantSettingRepository);
	}

	/*
	 * The row writes the CRUD controller gives `/tenant-setting` (`POST /`, `PUT :id`, `DELETE :id`, `DELETE :id/soft`,
	 * `PUT :id/recover`) and their GraphQL fields name a row by its id, so they could create, rename, change, remove or
	 * bring back an operator-only setting (`operator-only-tenant-settings.ts`) that the settings document routes refuse.
	 * Each checks the names of the rows it touches, and the name it gives one, before it writes.
	 */

	/**
	 * Creates a setting row, unless it is an operator-only setting and the caller does not operate the installation.
	 */
	public async create(entity: IPartialEntity<TenantSetting>): Promise<TenantSetting> {
		assertMayWriteTenantSettings([entity?.name]);
		await this.assertChannelNotForeign(entity);
		return await super.create(entity);
	}

	/**
	 * Updates setting rows, unless one of them is, or the update renames one to, an operator-only setting and the
	 * caller does not operate the installation.
	 */
	public async update(
		id: string | FindOptionsWhere<TenantSetting>,
		partialEntity: QueryDeepPartialEntity<TenantSetting>
	): Promise<TenantSetting | UpdateResult> {
		assertMayWriteTenantSettings([
			(partialEntity as Partial<TenantSetting> | undefined)?.name,
			...(await this.namesOfRows(id))
		]);
		await this.assertChannelNotForeign(partialEntity);
		return await super.update(id, partialEntity);
	}

	/** Holds the channel a setting row states, a plain id column, to the caller's tenant. */
	private async assertChannelNotForeign(written: object): Promise<void> {
		await assertPlainReferencesNotForeign(
			this.typeOrmRepository.manager,
			written ?? {},
			{ channelId: 'channel' },
			RequestContext.currentTenantId()
		);
	}

	/**
	 * Deletes setting rows, unless one of them is an operator-only setting and the caller does not operate the
	 * installation: without the row, the deployment default applies again.
	 */
	public async delete(
		criteria: string | FindOptionsWhere<TenantSetting>,
		options?: LegacyFindOneOptions<TenantSetting>
	): Promise<DeleteResult> {
		const where = typeof criteria === 'string' ? { id: criteria } : { ...criteria, ...(options?.where ?? {}) };
		assertMayWriteTenantSettings(await this.namesOfRows(where as FindOptionsWhere<TenantSetting>));
		return await super.delete(criteria, options);
	}

	/**
	 * Soft-deletes a setting row, unless it is an operator-only setting and the caller does not operate the
	 * installation. Checked before the base method, which answers any failure as a 404.
	 */
	public async softRemove(
		id: ID,
		options?: IFindOneOptions<TenantSetting>,
		saveOptions?: SaveOptions
	): Promise<TenantSetting> {
		assertMayWriteTenantSettings(await this.namesOfRows(id));
		return await super.softRemove(id, options, saveOptions);
	}

	/**
	 * Brings a soft-deleted setting row back, unless it is an operator-only setting and the caller does not operate the
	 * installation.
	 */
	public async softRecover(
		id: ID,
		options?: IFindOneOptions<TenantSetting>,
		saveOptions?: SaveOptions
	): Promise<TenantSetting> {
		assertMayWriteTenantSettings(await this.namesOfRows(id));
		return await super.softRecover(id, options, saveOptions);
	}

	/**
	 * The names of the caller's setting rows that a write names, soft-deleted ones included.
	 *
	 * A criteria with no member selects nothing here, and the write itself answers it as it always has. A lookup that
	 * fails (an id that is not a UUID) is answered as the row writes answer a missing row, never let through unchecked.
	 *
	 * @param criteria A row id, or the conditions of the write.
	 * @returns The names of the rows, in the caller's tenant.
	 * @throws NotFoundException when the rows cannot be read.
	 */
	private async namesOfRows(criteria: string | FindOptionsWhere<TenantSetting>): Promise<string[]> {
		const where = (typeof criteria === 'string' ? { id: criteria } : criteria) as FindOptionsWhere<TenantSetting>;
		if (!where || typeof where !== 'object' || Object.keys(where).length === 0) {
			return [];
		}
		try {
			const rows = await this.find({ where, withDeleted: true });
			return (rows ?? []).map((row) => row.name);
		} catch {
			throw new NotFoundException('The record was not found');
		}
	}

	/**
	 * Retrieves settings with hierarchical cascade resolution.
	 * Priority (highest to lowest): Tenant DB → Global DB (tenantId=NULL) → Environment variables
	 *
	 * @param {string[]} names - Array of setting names to retrieve.
	 * @param {ID} [tenantId] - Optional tenant ID. If not provided, only global and env settings are returned.
	 * @param {Record<string, string>} [envDefaults] - Optional environment variable defaults (key = setting name, value = env value).
	 * @returns {Promise<Record<string, string>>} - A key-value pair object with resolved settings.
	 */
	async getResolvedSettings(
		names: string[],
		tenantId?: ID,
		envDefaults?: Record<string, string>
	): Promise<Record<string, string>> {
		// Start with environment defaults
		const resolvedSettings: Record<string, string> = { ...(envDefaults || {}) };

		// Fetch global settings (tenantId = NULL)
		let globalSettings: TenantSetting[];
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const { where: globalWhere, mikroOptions: globalMikroOptions } =
					parseTypeORMFindToMikroOrm<TenantSetting>({
						where: { name: In(names), tenantId: IsNull() }
					});
				const globalItems = await this.mikroOrmRepository.find(globalWhere, globalMikroOptions);
				globalSettings = globalItems.map((entity: TenantSetting) => this.serialize(entity)) as TenantSetting[];
				break;
			}
			case MultiORMEnum.TypeORM: {
				globalSettings = await this.typeOrmRepository.find({
					where: { name: In(names), tenantId: IsNull() }
				});
				break;
			}
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}

		// Override with global DB settings
		for (const setting of globalSettings) {
			if (setting.value !== undefined && setting.value !== null) {
				resolvedSettings[setting.name] = setting.value;
			}
		}

		// If tenantId is provided, fetch tenant-specific settings
		if (tenantId) {
			let tenantSettings: TenantSetting[];
			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const { where: tenantWhere, mikroOptions: tenantMikroOptions } =
						parseTypeORMFindToMikroOrm<TenantSetting>({
							where: { name: In(names), tenantId: tenantId as string }
						});
					const tenantItems = await this.mikroOrmRepository.find(tenantWhere, tenantMikroOptions);
					tenantSettings = tenantItems.map((entity: TenantSetting) =>
						this.serialize(entity)
					) as TenantSetting[];
					break;
				}
				case MultiORMEnum.TypeORM: {
					tenantSettings = await this.typeOrmRepository.find({
						where: { name: In(names), tenantId: tenantId as string }
					});
					break;
				}
				default:
					throw new Error(`Not implemented for ${this.ormType}`);
			}

			// Override with tenant-specific settings
			for (const setting of tenantSettings) {
				if (setting.value !== undefined && setting.value !== null) {
					resolvedSettings[setting.name] = setting.value;
				}
			}
		}

		return resolvedSettings;
	}

	/**
	 * Resolves settings for a tenant, and for one of its organizations and channels when the call names them. Per
	 * setting, the most binding level that holds a value wins: the value an ancestor of the organization enforces, the
	 * channel's, the organization's own, the value the nearest ancestor sets for its descendants, the tenant's, the
	 * installation's, the environment's, and last the default the plugin that declares the setting states. The two
	 * ancestor levels answer only when a package binds {@link SETTING_INHERITANCE}.
	 *
	 * A setting declared at a scope is never read at a narrower level: one declared `TENANT` ignores the organization
	 * and channel values, one declared `ORGANIZATION` the channel values. Unlike {@link getResolvedSettings}, the tenant
	 * level reads only the tenant-wide rows, so an organization's own value never stands for the tenant's.
	 *
	 * @param names The settings.
	 * @param options The tenant, the organization and the channel, and the environment's values.
	 * @returns Each setting some level gives a value, with that level.
	 */
	async resolve(names: string[], options: ISettingResolveOptions): Promise<Record<string, IResolvedSetting>> {
		const levels = await this.readSettingLevels(names, options);
		const resolved: Record<string, IResolvedSetting> = {};
		for (const name of names) {
			const setting = this.resolveSetting(name, levels);
			if (setting) {
				resolved[name] = setting;
			}
		}
		return resolved;
	}

	/**
	 * Saves an organization's own values (rows of scope `ORGANIZATION`), which {@link resolve} reads above the
	 * tenant's. A setting an ancestor of the organization enforces is refused, and so is an operator-only setting
	 * unless the caller operates the installation.
	 *
	 * @param organizationId The organization.
	 * @param values The values, by setting name, as stored.
	 * @param tenantId The tenant, where no request names one.
	 * @returns The saved values, by setting name.
	 * @throws BadRequestException when the tenant or the organization is missing.
	 * @throws UnprocessableEntityException (`ORG_DEFAULT_ENFORCED`) when an ancestor enforces one of the settings.
	 */
	async saveOrganizationSettings(
		organizationId: ID,
		values: Record<string, string>,
		tenantId?: ID
	): Promise<Record<string, string>> {
		const organization: ISettingOrganization = {
			tenantId: RequestContext.currentTenantId() ?? tenantId,
			organizationId
		};
		const isAddressed = Boolean(organization.tenantId) && Boolean(organization.organizationId);
		if (!isAddressed) {
			throw new BadRequestException('A tenant and an organization are required to save organization settings.');
		}
		const names = keys(values ?? {});
		if (names.length === 0) {
			return {};
		}
		assertMayWriteTenantSettings(names);
		assertNotEnforced(await this.inheritedSettings(names, organization));
		return await this.upsertSettingRows(values, organizationSettingLevel(organization), {
			...organization,
			scope: SettingScope.ORGANIZATION
		});
	}

	/**
	 * One setting at the most binding level that holds a value for it, decoded to the type its declaration states;
	 * otherwise its declared default.
	 *
	 * @param name The setting.
	 * @param levels The values of each level.
	 * @returns The setting, or `undefined` when nothing gives it a value.
	 */
	private resolveSetting(name: string, levels: SettingLevels): IResolvedSetting | undefined {
		const declaration = this.pluginSettingRegistry?.find(name);
		const stored = pickSettingLevel(name, levels, declaration?.scope);
		if (stored && declaration) {
			if (!this.pluginSettingRegistry.isDecodable(name, stored.value)) {
				return { value: declaration.default, source: SettingSource.DEFAULT };
			}
			return { ...stored, value: this.pluginSettingRegistry.decode(name, stored.value) };
		}
		if (stored) {
			return stored;
		}
		if (declaration?.default !== undefined) {
			return { value: declaration.default, source: SettingSource.DEFAULT };
		}
		return undefined;
	}

	/**
	 * The values each level the call names holds for the settings.
	 *
	 * @param names The settings.
	 * @param options The tenant, the organization and the channel, and the environment's values.
	 * @returns The values, per level.
	 */
	private async readSettingLevels(names: string[], options: ISettingResolveOptions): Promise<SettingLevels> {
		const levels = emptySettingLevels();
		if (names.length === 0) {
			return levels;
		}
		levels[SettingSource.ENVIRONMENT] = settingLevelValues(options?.envDefaults ?? {});
		levels[SettingSource.GLOBAL] = await this.storedSettingValues(names, globalSettingLevel());
		// Without a tenant, no criteria below may be built: a missing member would select every tenant's rows.
		if (!options?.tenantId) {
			return levels;
		}
		const { tenantId, organizationId, channelId } = options;
		levels[SettingSource.TENANT] = await this.storedSettingValues(names, tenantSettingLevel(tenantId));
		if (organizationId) {
			Object.assign(levels, await this.readOrganizationLevels(names, { tenantId, organizationId }));
		}
		if (channelId) {
			levels[SettingSource.CHANNEL] = await this.storedSettingValues(
				names,
				channelSettingLevel(tenantId, channelId)
			);
		}
		return levels;
	}

	/**
	 * The organization's own values and what its ancestors give it.
	 *
	 * @param names The settings.
	 * @param organization The organization.
	 * @returns The organization, enforced and inherited levels.
	 */
	private async readOrganizationLevels(
		names: string[],
		organization: ISettingOrganization
	): Promise<Pick<SettingLevels, SettingSource.ORGANIZATION | SettingSource.ENFORCED | SettingSource.INHERITED>> {
		const own = await this.storedSettingValues(names, organizationSettingLevel(organization));
		const inherited = await this.inheritedSettings(names, organization);
		return { [SettingSource.ORGANIZATION]: own, ...ancestorSettingLevels(inherited) };
	}

	/**
	 * The values one level stores for the settings, through the ORM in use.
	 *
	 * @param names The settings.
	 * @param level The rows of the level, as a criteria.
	 * @returns The values the level holds.
	 */
	private async storedSettingValues(
		names: string[],
		level: FindOptionsWhere<TenantSetting>
	): Promise<Map<string, ISettingLevelValue>> {
		const stored = await this.getSettings({ where: { ...level, name: In(names) } });
		return settingLevelValues(stored);
	}

	/**
	 * What the ancestors of an organization give the settings: nothing when no inheritance is bound.
	 *
	 * @param names The settings.
	 * @param organization The organization.
	 * @returns What the ancestors give.
	 */
	private async inheritedSettings(names: string[], organization: ISettingOrganization): Promise<IInheritedSetting[]> {
		if (!this.settingInheritance) {
			return [];
		}
		return await this.settingInheritance.inheritedSettings(names, organization);
	}

	/**
	 * Saves or updates global settings in the database (tenantId = NULL).
	 *
	 * @param {ITenantSetting} input - An object containing settings where keys are setting names and values are setting values.
	 * @returns {Promise<ITenantSetting>} - Returns the updated settings as a key-value object.
	 */
	async saveGlobalSettings(input: ITenantSetting): Promise<ITenantSetting> {
		return await this.upsertSettingRows(input, { tenantId: IsNull() }, { tenantId: null });
	}

	/**
	 * Writes setting values at one level of the store: the rows the level already holds for the names take the new
	 * values, and a row is created for every other name.
	 *
	 * @param input The values, by setting name.
	 * @param level The rows of the level, as a criteria.
	 * @param newRow What a created row carries besides its name and its value.
	 * @returns The saved values, by setting name.
	 */
	private async upsertSettingRows(
		input: ITenantSetting | Record<string, string>,
		level: FindOptionsWhere<TenantSetting>,
		newRow: Partial<TenantSetting>
	): Promise<Record<string, string>> {
		const where: FindOptionsWhere<TenantSetting> = { name: In(keys(input)), ...level };
		let settings: TenantSetting[];
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const { where: mikroWhere, mikroOptions } = parseTypeORMFindToMikroOrm<TenantSetting>({ where });
				// The managed entities, written back below: a serialized copy is a plain object, which
				// persistAndFlush rejects (not a discovered entity), so saving an existing setting failed.
				// Read with the default load hints: with the helper's `any` hints, `find` would return
				// `Loaded<TenantSetting, any, any, any>[]`, which is not assignable to `TenantSetting[]`.
				settings = await this.mikroOrmRepository.find(mikroWhere, mikroOptions as FindOptions<TenantSetting>);
				break;
			}
			case MultiORMEnum.TypeORM: {
				settings = await this.typeOrmRepository.find({ where });
				break;
			}
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}

		const settingsByName = indexBy(settings, 'name');
		const saveInput: TenantSetting[] = [];

		for (const key in input) {
			if (Object.prototype.hasOwnProperty.call(input, key)) {
				const setting = settingsByName[key];
				if (setting !== undefined) {
					setting.value = input[key];
					saveInput.push(setting);
				} else {
					saveInput.push(
						new TenantSetting({
							value: input[key],
							name: key,
							...newRow
						})
					);
				}
			}
		}

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const rows = saveInput.map((setting) => toMikroOrmRow<TenantSetting>(this.mikroOrmRepository, setting));
				await this.mikroOrmRepository.getEntityManager().persistAndFlush(rows);
				break;
			}
			case MultiORMEnum.TypeORM: {
				await this.typeOrmRepository.save(saveInput);
				break;
			}
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
		return object(pluck(saveInput, 'name'), pluck(saveInput, 'value'));
	}

	/**
	 * Refuses a write of the installation-wide settings by anyone but the operator of the installation
	 * (see `global-setting-writer.ts`): `GLOBAL_SETTING` alone is held by every tenant's super admin.
	 *
	 * @throws ForbiddenException when the signed-in user does not operate the installation.
	 */
	async assertMayWriteGlobalSettings(): Promise<void> {
		if (!(await mayWriteGlobalSettings(RequestContext.currentUserId(), () => this.countTenants()))) {
			throw new ForbiddenException(
				`Only the operator of this installation may change its global settings (${OPERATOR_USER_IDS_ENV}).`
			);
		}
	}

	/**
	 * How many tenants the installation has, soft-deleted ones aside.
	 *
	 * @returns The number of tenants.
	 */
	async countTenants(): Promise<number> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return await this.mikroOrmRepository.getEntityManager().count(Tenant, {});
			case MultiORMEnum.TypeORM:
				return await this.typeOrmRepository.manager.count(Tenant);
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * Retrieves global settings from the database (tenantId = NULL).
	 *
	 * @param {string[]} [names] - Optional array of setting names to retrieve. If not provided, all global settings are returned.
	 * @returns {Promise<Record<string, any>>} - A key-value pair object with global settings.
	 */
	async getGlobalSettings(names?: string[]): Promise<Record<string, any>> {
		const whereClause: any = { tenantId: IsNull() };
		if (names && names.length > 0) {
			whereClause.name = In(names);
		}

		let settings: TenantSetting[];
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const { where, mikroOptions } = parseTypeORMFindToMikroOrm<TenantSetting>({
					where: whereClause
				});
				const items = await this.mikroOrmRepository.find(where, mikroOptions);
				settings = items.map((entity: TenantSetting) => this.serialize(entity)) as TenantSetting[];
				break;
			}
			case MultiORMEnum.TypeORM: {
				settings = await this.typeOrmRepository.find({ where: whereClause });
				break;
			}
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
		return object(pluck(settings, 'name'), pluck(settings, 'value'));
	}

	/**
	 * Retrieves tenant settings from the database based on the ORM type being used.
	 *
	 * @param {FindManyOptions} [request] - Optional query options for filtering settings.
	 * @returns {Promise<Record<string, any>>} - A key-value pair object where keys are setting names and values are setting values.
	 *
	 * @throws {Error} - Throws an error if the ORM type is not implemented.
	 */
	async getSettings(request?: FindManyOptions<TenantSetting>): Promise<Record<string, any>> {
		let settings: TenantSetting[];

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const { where, mikroOptions } = parseTypeORMFindToMikroOrm<TenantSetting>(request);
				const items = await this.mikroOrmRepository.find(where, mikroOptions);
				settings = items.map((entity: TenantSetting) => this.serialize(entity)) as TenantSetting[];
				break;
			}
			case MultiORMEnum.TypeORM: {
				settings = await this.typeOrmRepository.find(request);
				break;
			}
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}

		return object(pluck(settings, 'name'), pluck(settings, 'value'));
	}

	/**
	 * Saves or updates tenant settings in the database.
	 *
	 * @param {ITenantSetting} input - An object containing tenant settings where keys are setting names and values are setting values.
	 * @param {ID} tenantId - The unique identifier of the tenant.
	 * @returns {Promise<ITenantSetting>} - Returns the updated settings as a key-value object.
	 *
	 * @throws {Error} - Throws an error if the operation fails.
	 */
	async saveSettings(input: ITenantSetting, tenantId: ID): Promise<ITenantSetting> {
		// Tenant-wide rows only: an organization's own row of the same name is never written by a tenant save. Scope is
		// not read, because older tenant rows may carry none.
		return await this.upsertSettingRows(input, { tenantId, organizationId: IsNull() }, { tenantId });
	}

	/**
	 * Verify Wasabi Configuration
	 * @param entity - Configuration details for Wasabi
	 * @returns Promise containing the verification status
	 */
	public async verifyWasabiConfiguration(
		entity: IWasabiFileStorageProviderConfig
	): Promise<Object | BadRequestException> {
		// Validate the input data (You can use class-validator for validation)
		if (!entity.wasabi_aws_access_key_id || !entity.wasabi_aws_secret_access_key) {
			throw new HttpException(
				'Please include the required parameters as some are missing in your request.',
				HttpStatus.BAD_REQUEST
			);
		}

		// Create S3 wasabi endpoint: the API connects to it, so it must point at a public host.
		const endpoint = entity.wasabi_aws_service_url;
		const refusal = endpoint ? refusalForStorageEndpoint(endpoint) : undefined;
		if (refusal) {
			throw new BadRequestException(refusal);
		}

		// Create S3 wasabi region
		const region = entity.wasabi_aws_default_region;

		// Create S3 client service object
		const s3Client = new S3Client({
			credentials: {
				accessKeyId: entity.wasabi_aws_access_key_id,
				secretAccessKey: entity.wasabi_aws_secret_access_key
			},
			region,
			endpoint,
			/**
			 * Whether to force path style URLs for S3 objects
			 * (e.g., https://s3.amazonaws.com/<bucketName>/<key> instead of https://<bucketName>.s3.amazonaws.com/<key>
			 */
			forcePathStyle: entity.wasabi_aws_force_path_style,
			// A public name that resolves to a private address is refused when the connection is made.
			...(endpoint ? { requestHandler: { httpsAgent: tenantStorageHttpsAgent() } } : {})
		});

		// Create the parameters for calling createBucket
		const params: CreateBucketCommandInput = {
			Bucket: entity.wasabi_aws_bucket
		};

		try {
			// call S3 to create the bucket
			const data: CreateBucketCommandOutput = await s3Client.send(new CreateBucketCommand(params));
			return new Object({
				status: HttpStatus.CREATED,
				message: `${entity.wasabi_aws_bucket} is created successfully in ${entity.wasabi_aws_default_region}`,
				data
			});
		} catch (error) {
			console.log('Error while creating wasabi bucket: %s', params.Bucket);
			throw new HttpException(error, HttpStatus.BAD_REQUEST, {
				description: `Error while creating wasabi bucket: ${params.Bucket}`
			});
		}
	}
}
