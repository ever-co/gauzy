import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import {
	EventBusModule,
	FeatureModule,
	Product,
	ProductTranslation,
	ProductVariant,
	ProductVariantSetting,
	RolePermissionModule
} from '@gauzy/core';
import { CatalogItemService } from './catalog-item/catalog-item.service';
import { ProductVariantSaleService } from './product-variant-sale/product-variant-sale.service';
import { Collection } from './collection/collection.entity';
import { CollectionController } from './collection/collection.controller';
import { CollectionService } from './collection/collection.service';
import { CollectionChannel } from './collection-channel/collection-channel.entity';
import { CollectionChannelController } from './collection-channel/collection-channel.controller';
import { CollectionChannelService } from './collection-channel/collection-channel.service';
import { CollectionProduct } from './collection-product/collection-product.entity';
import { CollectionProductController } from './collection-product/collection-product.controller';
import { CollectionProductService } from './collection-product/collection-product.service';
import { CollectionVariant } from './collection-variant/collection-variant.entity';
import { CollectionVariantController } from './collection-variant/collection-variant.controller';
import { CollectionVariantService } from './collection-variant/collection-variant.service';
import { resolvers } from './graphql/resolvers';
import { ProductChannel } from './product-channel/product-channel.entity';
import { ProductChannelController } from './product-channel/product-channel.controller';
import { ProductChannelService } from './product-channel/product-channel.service';
import { ProductRelation } from './product-relation/product-relation.entity';
import { ProductRelationController } from './product-relation/product-relation.controller';
import { ProductRelationService } from './product-relation/product-relation.service';
import { ProductVariantChannel } from './product-variant-channel/product-variant-channel.entity';
import { ProductVariantChannelController } from './product-variant-channel/product-variant-channel.controller';
import { ProductVariantChannelService } from './product-variant-channel/product-variant-channel.service';
import { ProductVariantMedia } from './product-variant-media/product-variant-media.entity';
import { ProductVariantMediaController } from './product-variant-media/product-variant-media.controller';
import { ProductVariantMediaService } from './product-variant-media/product-variant-media.service';
import { TagProductVariant } from './tag-product-variant/tag-product-variant.entity';
import { TagProductVariantController } from './tag-product-variant/tag-product-variant.controller';
import { TagProductVariantService } from './tag-product-variant/tag-product-variant.service';
import { MikroOrmCollectionRepository } from './collection/repository/mikro-orm-collection.repository';
import { TypeOrmCollectionRepository } from './collection/repository/type-orm-collection.repository';
import { MikroOrmCollectionChannelRepository } from './collection-channel/repository/mikro-orm-collection-channel.repository';
import { TypeOrmCollectionChannelRepository } from './collection-channel/repository/type-orm-collection-channel.repository';
import { MikroOrmCollectionProductRepository } from './collection-product/repository/mikro-orm-collection-product.repository';
import { TypeOrmCollectionProductRepository } from './collection-product/repository/type-orm-collection-product.repository';
import { MikroOrmCollectionVariantRepository } from './collection-variant/repository/mikro-orm-collection-variant.repository';
import { TypeOrmCollectionVariantRepository } from './collection-variant/repository/type-orm-collection-variant.repository';
import { MikroOrmProductChannelRepository } from './product-channel/repository/mikro-orm-product-channel.repository';
import { TypeOrmProductChannelRepository } from './product-channel/repository/type-orm-product-channel.repository';
import { MikroOrmProductRelationRepository } from './product-relation/repository/mikro-orm-product-relation.repository';
import { TypeOrmProductRelationRepository } from './product-relation/repository/type-orm-product-relation.repository';
import { MikroOrmProductVariantChannelRepository } from './product-variant-channel/repository/mikro-orm-product-variant-channel.repository';
import { TypeOrmProductVariantChannelRepository } from './product-variant-channel/repository/type-orm-product-variant-channel.repository';
import { MikroOrmProductVariantMediaRepository } from './product-variant-media/repository/mikro-orm-product-variant-media.repository';
import { TypeOrmProductVariantMediaRepository } from './product-variant-media/repository/type-orm-product-variant-media.repository';
import { MikroOrmTagProductVariantRepository } from './tag-product-variant/repository/mikro-orm-tag-product-variant.repository';
import { TypeOrmTagProductVariantRepository } from './tag-product-variant/repository/type-orm-tag-product-variant.repository';
import { Brand } from './brand/brand.entity';
import { BrandTranslation } from './brand/brand-translation.entity';
import { BrandController } from './brand/brand.controller';
import { BrandService } from './brand/brand.service';
import { MikroOrmBrandRepository } from './brand/repository/mikro-orm-brand.repository';
import { TypeOrmBrandRepository } from './brand/repository/type-orm-brand.repository';
import { Manufacturer } from './manufacturer/manufacturer.entity';
import { ManufacturerController } from './manufacturer/manufacturer.controller';
import { ManufacturerService } from './manufacturer/manufacturer.service';
import { MikroOrmManufacturerRepository } from './manufacturer/repository/mikro-orm-manufacturer.repository';
import { TypeOrmManufacturerRepository } from './manufacturer/repository/type-orm-manufacturer.repository';
import { ItemManufacturerPart } from './item-manufacturer-part/item-manufacturer-part.entity';
import { ItemAttribute } from './item-attribute/item-attribute.entity';
import { ItemAttributeTranslation } from './item-attribute/item-attribute-translation.entity';
import { ItemAttributeController } from './item-attribute/item-attribute.controller';
import { ItemAttributeService } from './item-attribute/item-attribute.service';
import { OptionGroupLinkService } from './item-attribute/option-group-link.service';
import { MikroOrmItemAttributeRepository } from './item-attribute/repository/mikro-orm-item-attribute.repository';
import { TypeOrmItemAttributeRepository } from './item-attribute/repository/type-orm-item-attribute.repository';
import { ItemAttributeValue } from './item-attribute-value/item-attribute-value.entity';
import { ItemAttributeValueTranslation } from './item-attribute-value/item-attribute-value-translation.entity';
import { ItemAttributeValueController } from './item-attribute-value/item-attribute-value.controller';
import { ItemAttributeValueService } from './item-attribute-value/item-attribute-value.service';
import { MikroOrmItemAttributeValueRepository } from './item-attribute-value/repository/mikro-orm-item-attribute-value.repository';
import { TypeOrmItemAttributeValueRepository } from './item-attribute-value/repository/type-orm-item-attribute-value.repository';
import { ItemVariantAttribute } from './item-variant-attribute/item-variant-attribute.entity';
import { ItemVariantAttributeController } from './item-variant-attribute/item-variant-attribute.controller';
import { ItemVariantAttributeService } from './item-variant-attribute/item-variant-attribute.service';
import { MikroOrmItemVariantAttributeRepository } from './item-variant-attribute/repository/mikro-orm-item-variant-attribute.repository';
import { TypeOrmItemVariantAttributeRepository } from './item-variant-attribute/repository/type-orm-item-variant-attribute.repository';

/**
 * The catalog plugin's own module.
 *
 * Both ORM registrations are declared for every entity, so the same module boots under either ORM.
 * `EventBusModule` is imported because the services publish their domain events through the platform
 * bus rather than through a private one, which is what lets a subscriber outside this plugin hear them.
 *
 * The product, its translations, its variants and a variant's settings are the platform's own tables
 * and stay in the domain that owns them; they are registered here because two reads of this package
 * answer about them — which variant a product is offered as, and what a referenced product or variant
 * is — and a package that answers about a row reads it rather than keeping a copy of it.
 */
@Module({
	controllers: [
		CollectionController,
		CollectionProductController,
		CollectionVariantController,
		CollectionChannelController,
		ProductChannelController,
		ProductVariantChannelController,
		ProductRelationController,
		ProductVariantMediaController,
		TagProductVariantController,
		BrandController,
		ManufacturerController,
		ItemAttributeValueController,
		ItemAttributeController,
		ItemVariantAttributeController
	],
	imports: [
		// The controllers below are guarded, and the guard resolves the caller's permissions.
		RolePermissionModule,
		// The feature guard on the controllers reads the feature service.
		FeatureModule,
		TypeOrmModule.forFeature([
			Collection,
			CollectionProduct,
			CollectionVariant,
			CollectionChannel,
			ProductChannel,
			ProductVariantChannel,
			ProductRelation,
			ProductVariantMedia,
			TagProductVariant,
			Product,
			ProductTranslation,
			ProductVariant,
			ProductVariantSetting,
			Brand,
			BrandTranslation,
			Manufacturer,
			ItemManufacturerPart,
			ItemAttribute,
			ItemAttributeTranslation,
			ItemAttributeValue,
			ItemAttributeValueTranslation,
			ItemVariantAttribute
		]),
		MikroOrmModule.forFeature([
			Collection,
			CollectionProduct,
			CollectionVariant,
			CollectionChannel,
			ProductChannel,
			ProductVariantChannel,
			ProductRelation,
			ProductVariantMedia,
			TagProductVariant,
			Product,
			ProductTranslation,
			ProductVariant,
			ProductVariantSetting,
			Brand,
			BrandTranslation,
			Manufacturer,
			ItemManufacturerPart,
			ItemAttribute,
			ItemAttributeTranslation,
			ItemAttributeValue,
			ItemAttributeValueTranslation,
			ItemVariantAttribute
		]),
		EventBusModule
	],
	providers: [
		CollectionService,
		CollectionProductService,
		CollectionVariantService,
		CollectionChannelService,
		ProductChannelService,
		ProductVariantChannelService,
		ProductRelationService,
		ProductVariantMediaService,
		TagProductVariantService,
		CatalogItemService,
		ProductVariantSaleService,
		TypeOrmCollectionRepository,
		MikroOrmCollectionRepository,
		TypeOrmCollectionProductRepository,
		MikroOrmCollectionProductRepository,
		TypeOrmCollectionVariantRepository,
		MikroOrmCollectionVariantRepository,
		TypeOrmCollectionChannelRepository,
		MikroOrmCollectionChannelRepository,
		TypeOrmProductChannelRepository,
		MikroOrmProductChannelRepository,
		TypeOrmProductVariantChannelRepository,
		MikroOrmProductVariantChannelRepository,
		TypeOrmProductRelationRepository,
		MikroOrmProductRelationRepository,
		TypeOrmProductVariantMediaRepository,
		MikroOrmProductVariantMediaRepository,
		TypeOrmTagProductVariantRepository,
		MikroOrmTagProductVariantRepository,
		BrandService,
		TypeOrmBrandRepository,
		MikroOrmBrandRepository,
		ManufacturerService,
		TypeOrmManufacturerRepository,
		MikroOrmManufacturerRepository,
		ItemAttributeService,
		OptionGroupLinkService,
		TypeOrmItemAttributeRepository,
		MikroOrmItemAttributeRepository,
		ItemAttributeValueService,
		TypeOrmItemAttributeValueRepository,
		MikroOrmItemAttributeValueRepository,
		ItemVariantAttributeService,
		TypeOrmItemVariantAttributeRepository,
		MikroOrmItemVariantAttributeRepository,
		...resolvers
	],
	exports: [
		CollectionService,
		CollectionProductService,
		CollectionVariantService,
		CollectionChannelService,
		ProductChannelService,
		ProductVariantChannelService,
		ProductRelationService,
		ProductVariantMediaService,
		TagProductVariantService,
		CatalogItemService,
		ProductVariantSaleService,
		BrandService,
		ManufacturerService,
		ItemAttributeService,
		ItemAttributeValueService,
		ItemVariantAttributeService
	]
})
export class CatalogModule {}
