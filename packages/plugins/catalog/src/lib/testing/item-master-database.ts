import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EntityCaseNamingStrategy, MikroORM } from '@mikro-orm/core';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { SoftDeleteHandler } from 'mikro-orm-soft-delete';
import { DataSource, EntityTarget, ObjectLiteral } from 'typeorm';
import { TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { ID } from '@gauzy/contracts';
import {
	ImageAsset,
	Organization,
	Product,
	ProductOption,
	ProductOptionGroup,
	ProductOptionTranslation,
	ProductVariant,
	RequestContext,
	Tenant,
	coreEntities
} from '@gauzy/core';
import { BrandTranslation } from '../brand/brand-translation.entity';
import { Brand } from '../brand/brand.entity';
import { BrandService } from '../brand/brand.service';
import { MikroOrmBrandRepository } from '../brand/repository/mikro-orm-brand.repository';
import { TypeOrmBrandRepository } from '../brand/repository/type-orm-brand.repository';
import { ItemAttributeTranslation } from '../item-attribute/item-attribute-translation.entity';
import { ItemAttribute } from '../item-attribute/item-attribute.entity';
import { ItemAttributeService } from '../item-attribute/item-attribute.service';
import { OptionGroupLinkService } from '../item-attribute/option-group-link.service';
import { MikroOrmItemAttributeRepository } from '../item-attribute/repository/mikro-orm-item-attribute.repository';
import { TypeOrmItemAttributeRepository } from '../item-attribute/repository/type-orm-item-attribute.repository';
import { ItemAttributeValueTranslation } from '../item-attribute-value/item-attribute-value-translation.entity';
import { ItemAttributeValue } from '../item-attribute-value/item-attribute-value.entity';
import { ItemAttributeValueService } from '../item-attribute-value/item-attribute-value.service';
import { MikroOrmItemAttributeValueRepository } from '../item-attribute-value/repository/mikro-orm-item-attribute-value.repository';
import { TypeOrmItemAttributeValueRepository } from '../item-attribute-value/repository/type-orm-item-attribute-value.repository';
import { ItemManufacturerPart } from '../item-manufacturer-part/item-manufacturer-part.entity';
import { ItemVariantAttribute } from '../item-variant-attribute/item-variant-attribute.entity';
import { ItemVariantAttributeService } from '../item-variant-attribute/item-variant-attribute.service';
import { MikroOrmItemVariantAttributeRepository } from '../item-variant-attribute/repository/mikro-orm-item-variant-attribute.repository';
import { TypeOrmItemVariantAttributeRepository } from '../item-variant-attribute/repository/type-orm-item-variant-attribute.repository';
import { Manufacturer } from '../manufacturer/manufacturer.entity';
import { ManufacturerService } from '../manufacturer/manufacturer.service';
import { MikroOrmManufacturerRepository } from '../manufacturer/repository/mikro-orm-manufacturer.repository';
import { TypeOrmManufacturerRepository } from '../manufacturer/repository/type-orm-manufacturer.repository';

const ENTITIES = [
	...coreEntities,
	Brand,
	BrandTranslation,
	Manufacturer,
	ItemManufacturerPart,
	ItemAttribute,
	ItemAttributeTranslation,
	ItemAttributeValue,
	ItemAttributeValueTranslation,
	ItemVariantAttribute
];

/** How long a spec waits for the tables of the whole platform to be created. */
export const OPEN_TIMEOUT = 120_000;

/** Who asks, as the request context answers it. */
export interface ICaller {
	tenantId: ID;
	organizationId: ID;
	/** A tenant administrator reaches every organization of the tenant. */
	isTenantAdmin?: boolean;
}

/** A repository of either ORM, whose constructor the specs call as Nest and MikroORM do. */
type RepositoryClass<R> = new (...args: any[]) => R;

/**
 * A database of the platform's own entities and those of the item master, for specs that run the real services.
 *
 * Both ORMs work on one SQLite file, as they do on an installation. Which one the services use is decided when their
 * classes are loaded, by `DB_ORM`.
 */
export class ItemMasterDatabase {
	private constructor(
		readonly dataSource: DataSource,
		private readonly folder: string,
		private readonly orm?: MikroORM
	) {}

	public static async open(): Promise<ItemMasterDatabase> {
		const folder = mkdtempSync(join(tmpdir(), 'item-master-'));
		const database = join(folder, 'item-master.sqlite3');
		const dataSource = await new DataSource({
			type: 'better-sqlite3',
			database,
			entities: ENTITIES,
			synchronize: true,
			logging: false,
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
		}).initialize();
		const orm =
			process.env.DB_ORM === 'mikro-orm'
				? await MikroORM.init({
						driver: BetterSqliteDriver,
						dbName: database,
						entities: ENTITIES as any,
						namingStrategy: EntityCaseNamingStrategy,
						// Retires rows instead of deleting them, as the platform's own configuration does.
						extensions: [SoftDeleteHandler],
						persistOnCreate: true,
						allowGlobalContext: true
					})
				: undefined;

		return new ItemMasterDatabase(dataSource, folder, orm);
	}

	public brandService(): BrandService {
		return new BrandService(...this.repositories(TypeOrmBrandRepository, MikroOrmBrandRepository, Brand));
	}

	public manufacturerService(): ManufacturerService {
		return new ManufacturerService(
			...this.repositories(TypeOrmManufacturerRepository, MikroOrmManufacturerRepository, Manufacturer)
		);
	}

	/** The services of the attributes, wired to each other as the module wires them. */
	public attributeServices(): {
		attributes: ItemAttributeService;
		values: ItemAttributeValueService;
		links: OptionGroupLinkService;
		variantAttributes: ItemVariantAttributeService;
	} {
		const [typeOrm, mikroOrm] = this.repositories(
			TypeOrmItemAttributeRepository,
			MikroOrmItemAttributeRepository,
			ItemAttribute
		);
		const links = new OptionGroupLinkService(typeOrm);
		const attributes = new ItemAttributeService(typeOrm, mikroOrm, links);
		const values = new ItemAttributeValueService(
			...this.repositories(
				TypeOrmItemAttributeValueRepository,
				MikroOrmItemAttributeValueRepository,
				ItemAttributeValue
			),
			attributes,
			links
		);
		const variantAttributes = new ItemVariantAttributeService(
			...this.repositories(
				TypeOrmItemVariantAttributeRepository,
				MikroOrmItemVariantAttributeRepository,
				ItemVariantAttribute
			)
		);
		return { attributes, values, links, variantAttributes };
	}

	public async close(): Promise<void> {
		await this.orm?.close(true);
		await this.dataSource.destroy();
		rmSync(this.folder, { recursive: true, force: true });
	}

	/** Empties every table a spec writes. */
	public async clear(): Promise<void> {
		this.orm?.em.clear();
		await this.dataSource.query('PRAGMA foreign_keys = OFF');
		for (const { tableName, tableType } of this.dataSource.entityMetadatas) {
			if (tableType !== 'view') {
				await this.dataSource.query(`DELETE FROM "${tableName}"`);
			}
		}
		await this.dataSource.query('PRAGMA foreign_keys = ON');
	}

	public async addOrganization(tenantId: ID, organizationId: ID): Promise<ICaller> {
		const { manager } = this.dataSource;
		if (!(await manager.countBy(Tenant, { id: tenantId }))) {
			await manager.insert(Tenant, { id: tenantId, name: 'Northwind' });
		}
		await manager.insert(Organization, {
			id: organizationId,
			tenantId,
			name: 'Northwind Trading',
			currency: 'EUR',
			defaultValueDateType: 'TODAY'
		} as object);
		return { tenantId, organizationId };
	}

	public addImage(scope: { tenantId: ID; organizationId?: ID }): Promise<ID> {
		return this.add(ImageAsset, { name: 'logo.png', url: 'logo.png', ...scope });
	}

	public addProduct({ tenantId, organizationId }: ICaller, members: object = {}): Promise<ID> {
		return this.add(Product, { tenantId, organizationId, code: `P-${randomUUID()}`, ...members });
	}

	public addVariant({ tenantId, organizationId }: ICaller, productId: ID): Promise<ID> {
		return this.add(ProductVariant, { tenantId, organizationId, productId, internalReference: randomUUID() });
	}

	/** An option group as the item form stores it: of the tenant, without an organization. */
	public async addOptionGroup({ tenantId }: ICaller, productId: ID, name: string, options: string[]): Promise<ID> {
		const groupId = await this.add(ProductOptionGroup, { tenantId, productId, name });
		for (const option of options) {
			const referenceId = await this.add(ProductOption, { tenantId, groupId, name: option });
			await this.add(ProductOptionTranslation, { tenantId, referenceId, languageCode: 'en', name: option });
		}
		return groupId;
	}

	/** Gives a variant the options of a group with these names. */
	public async chooseOptions(variantId: ID, groupId: ID, names: string[]): Promise<void> {
		const options = await this.optionsOf(groupId);
		await this.dataSource.manager
			.createQueryBuilder()
			.relation(ProductVariant, 'options')
			.of(variantId)
			.add(options.filter(({ name }) => names.includes(name)).map(({ id }) => id));
	}

	public optionsOf(groupId: ID): Promise<ProductOption[]> {
		return this.dataSource.manager.find(ProductOption, { where: { groupId }, order: { name: 'ASC' } });
	}

	public async optionNamesOf(variantId: ID): Promise<string[]> {
		const variant = await this.dataSource.manager.findOne(ProductVariant, {
			where: { id: variantId },
			relations: { options: true }
		});
		return variant.options.map(({ name }) => name).sort();
	}

	public async add(entity: EntityTarget<ObjectLiteral>, members: object): Promise<ID> {
		const id = randomUUID();
		await this.dataSource.manager.insert(entity, { id, ...members });
		return id;
	}

	/** The repositories of both ORMs; the MikroORM one is a stand-in without members on a TypeORM run. */
	private repositories<T, M>(typeOrm: RepositoryClass<T>, mikroOrm: RepositoryClass<M>, entity: any): [T, M] {
		return [
			new typeOrm(this.dataSource.getRepository(entity)),
			this.orm ? new mikroOrm(this.orm.em, entity) : ({} as M)
		];
	}
}

/** Answers the request context with a caller, until the mocks of the spec are restored. */
export function signIn({ tenantId, organizationId, isTenantAdmin = false }: ICaller): void {
	const user = { id: randomUUID(), tenantId };
	jest.spyOn(RequestContext, 'currentUser').mockReturnValue(user as never);
	// The rows of a spec name no author: the user table stays empty.
	jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(null);
	jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(isTenantAdmin);
	jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(tenantId);
	jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(organizationId);
	jest.spyOn(RequestContext, 'currentEmployeeId').mockReturnValue(null);
	jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(isTenantAdmin);
}
