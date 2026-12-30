import * as chalk from 'chalk';
import { GauzyCorePlugin as Plugin, IOnPluginBootstrap, IOnPluginDestroy } from '@gauzy/plugin';
import { CATALOG_FEATURES } from './catalog.features';
import { CATALOG_PERMISSIONS } from './catalog.permissions';
import { CATALOG_SETTINGS } from './catalog.settings';
import { CatalogModule } from './catalog.module';
import { Collection } from './collection/collection.entity';
import { CollectionChannel } from './collection-channel/collection-channel.entity';
import { CollectionProduct } from './collection-product/collection-product.entity';
import { CollectionVariant } from './collection-variant/collection-variant.entity';
import { CreateCatalogTables1791000000100 } from './database/migrations/1791000000100-CreateCatalogTables';
import { ScopeCollectionOrgSlugToMerchandising1791000000627 } from './database/migrations/1791000000627-ScopeCollectionOrgSlugToMerchandising';
import { CreateItemMasterTables1791000022110 } from './database/migrations/1791000022110-CreateItemMasterTables';
import { ExtendProductRelation1791000022120 } from './database/migrations/1791000022120-ExtendProductRelation';
import { BackfillItemBarcodes1791000022130 } from './database/migrations/1791000022130-BackfillItemBarcodes';
import { EnableCatalogForActiveTenants1791000022140 } from './database/migrations/1791000022140-EnableCatalogForActiveTenants';
import { SeedItemMasterFeature1791000022150 } from './database/migrations/1791000022150-SeedItemMasterFeature';
import { CreateItemCompletenessAndTranslationDraftTables1791000022160 } from './database/migrations/1791000022160-CreateItemCompletenessAndTranslationDraftTables';
import { AddItemMasterForeignKeys1791000022910 } from './database/migrations/1791000022910-AddItemMasterForeignKeys';
import { SeedCatalogRolePermissions1791000022915 } from './database/migrations/1791000022915-SeedCatalogRolePermissions';
import { resolvers } from './graphql/resolvers';
import { schemaExtensions } from './graphql/schema-extensions';
import { ProductChannel } from './product-channel/product-channel.entity';
import { ProductRelation } from './product-relation/product-relation.entity';
import { ProductVariantChannel } from './product-variant-channel/product-variant-channel.entity';
import { ProductVariantMedia } from './product-variant-media/product-variant-media.entity';
import { TagProductVariant } from './tag-product-variant/tag-product-variant.entity';
import { Brand } from './brand/brand.entity';
import { BrandTranslation } from './brand/brand-translation.entity';
import { Manufacturer } from './manufacturer/manufacturer.entity';
import { ItemManufacturerPart } from './item-manufacturer-part/item-manufacturer-part.entity';
import { ItemBarcode } from './item-barcode/item-barcode.entity';
import { ItemAttribute } from './item-attribute/item-attribute.entity';
import { ItemAttributeTranslation } from './item-attribute/item-attribute-translation.entity';
import { ItemAttributeValue } from './item-attribute-value/item-attribute-value.entity';
import { ItemAttributeValueTranslation } from './item-attribute-value/item-attribute-value-translation.entity';
import { ItemVariantAttribute } from './item-variant-attribute/item-variant-attribute.entity';
import { ItemCustomerCode } from './item-customer-code/item-customer-code.entity';
import { ItemCustomerCodeSubscriber } from './item-customer-code/item-customer-code.subscriber';
import { ItemCodeAlias } from './item-code-alias/item-code-alias.entity';
import { ItemBundle } from './item-bundle/item-bundle.entity';
import { ItemBundleComponent } from './item-bundle-component/item-bundle-component.entity';
import { ItemDefault } from './item-default/item-default.entity';
import { ItemCompleteness } from './item-completeness/item-completeness.entity';
import { ItemTranslationDraft } from './item-translation-draft/item-translation-draft.entity';

/**
 * The catalog plugin.
 *
 * It contributes the publication, collection, facet, gallery and relation tables, the migration that
 * creates them — including the closure table for the collection tree, which is created by that
 * migration and deliberately not declared as an entity — the permissions and feature flags it needs,
 * and its slice of the GraphQL schema.
 *
 * `dependsOn` is empty: every table the catalogue references belongs to the platform kernel or to the
 * product tables the platform already owns, so the catalogue is a layer-one peer of the pricing and
 * tax packages rather than a consumer of either.
 */
@Plugin({
	/**
	 * An array of modules that will be imported and registered with the plugin.
	 */
	imports: [CatalogModule],
	/**
	 * An array of Entity classes. The plugin (or ORM) will register these entities for use within the
	 * application. `collection_closure` is not listed: the ORM maintains it for the collection tree and
	 * a class for it would let two writers disagree about its contents.
	 */
	entities: [
		Collection,
		CollectionProduct,
		CollectionVariant,
		CollectionChannel,
		ProductChannel,
		ProductVariantChannel,
		ProductRelation,
		ProductVariantMedia,
		TagProductVariant,
		Brand,
		BrandTranslation,
		Manufacturer,
		ItemManufacturerPart,
		ItemBarcode,
		ItemAttribute,
		ItemAttributeTranslation,
		ItemAttributeValue,
		ItemAttributeValueTranslation,
		ItemVariantAttribute,
		ItemCustomerCode,
		ItemCodeAlias,
		ItemBundle,
		ItemBundleComponent,
		ItemDefault,
		ItemCompleteness,
		ItemTranslationDraft
	],
	/**
	 * The entity subscribers of both ORMs: a customer code's owner key follows its owner on every write.
	 */
	subscribers: [ItemCustomerCodeSubscriber],
	/**
	 * The database migrations this plugin owns.
	 */
	migrations: [
		CreateCatalogTables1791000000100,
		ScopeCollectionOrgSlugToMerchandising1791000000627,
		CreateItemMasterTables1791000022110,
		ExtendProductRelation1791000022120,
		BackfillItemBarcodes1791000022130,
		EnableCatalogForActiveTenants1791000022140,
		SeedItemMasterFeature1791000022150,
		CreateItemCompletenessAndTranslationDraftTables1791000022160,
		AddItemMasterForeignKeys1791000022910,
		SeedCatalogRolePermissions1791000022915
	],
	/**
	 * The permissions this plugin contributes to the platform role model.
	 */
	permissions: CATALOG_PERMISSIONS,
	/**
	 * The feature flags this plugin contributes.
	 */
	features: CATALOG_FEATURES,
	/**
	 * The settings this plugin declares, each default keeping today's behavior.
	 */
	settings: CATALOG_SETTINGS,
	/**
	 * The GraphQL schema extension and the resolvers that serve it.
	 */
	extensions: {
		schema: schemaExtensions,
		resolvers
	},
	/**
	 * Plugins that must be loaded before this one. The catalogue needs none: everything it references is
	 * a platform table rather than another plugin's.
	 */
	dependsOn: []
})
export class CatalogPlugin implements IOnPluginBootstrap, IOnPluginDestroy {
	// We disable by default additional logging for each event to avoid cluttering the logs
	private logEnabled = true;

	/**
	 * Called when the plugin is being initialized.
	 */
	onPluginBootstrap(): void | Promise<void> {
		if (this.logEnabled) {
			console.log(chalk.green(`${CatalogPlugin.name} is being bootstrapped...`));
		}
	}

	/**
	 * Called when the plugin is being destroyed.
	 */
	onPluginDestroy(): void | Promise<void> {
		if (this.logEnabled) {
			console.log(chalk.red(`${CatalogPlugin.name} is being destroyed...`));
		}
	}
}
