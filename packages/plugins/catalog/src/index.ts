/**
 * Public API Surface of @gauzy/plugin-catalog
 */
export * from './lib/catalog.plugin';
export * from './lib/catalog.module';
export * from './lib/catalog.types';
export * from './lib/catalog.permissions';
export * from './lib/catalog.features';
export * from './lib/catalog.settings';
export * from './lib/events';
export * from './lib/graphql/schema-extensions';
export * from './lib/graphql/resolvers';
export * from './lib/database/migrations/1791000000100-CreateCatalogTables';

export * from './lib/collection/collection.entity';
export * from './lib/collection/collection.service';
export * from './lib/collection/collection.controller';
export * from './lib/collection/dto';
export * from './lib/collection/repository/type-orm-collection.repository';
export * from './lib/collection/repository/mikro-orm-collection.repository';

export * from './lib/collection-product/collection-product.entity';
export * from './lib/collection-product/collection-product.service';
export * from './lib/collection-product/collection-product.controller';
export * from './lib/collection-product/dto';
export * from './lib/collection-product/repository/type-orm-collection-product.repository';
export * from './lib/collection-product/repository/mikro-orm-collection-product.repository';

export * from './lib/collection-variant/collection-variant.entity';
export * from './lib/collection-variant/collection-variant.service';
export * from './lib/collection-variant/collection-variant.controller';
export * from './lib/collection-variant/dto';
export * from './lib/collection-variant/repository/type-orm-collection-variant.repository';
export * from './lib/collection-variant/repository/mikro-orm-collection-variant.repository';

export * from './lib/collection-channel/collection-channel.entity';
export * from './lib/collection-channel/collection-channel.service';
export * from './lib/collection-channel/collection-channel.controller';
export * from './lib/collection-channel/dto';
export * from './lib/collection-channel/repository/type-orm-collection-channel.repository';
export * from './lib/collection-channel/repository/mikro-orm-collection-channel.repository';

export * from './lib/product-channel/product-channel.entity';
export * from './lib/product-channel/product-channel.service';
export * from './lib/product-channel/product-channel.controller';
export * from './lib/product-channel/dto';
export * from './lib/product-channel/repository/type-orm-product-channel.repository';
export * from './lib/product-channel/repository/mikro-orm-product-channel.repository';

export * from './lib/product-variant-channel/product-variant-channel.entity';
export * from './lib/product-variant-channel/product-variant-channel.service';
export * from './lib/product-variant-channel/product-variant-channel.controller';
export * from './lib/product-variant-channel/dto';
export * from './lib/product-variant-channel/repository/type-orm-product-variant-channel.repository';
export * from './lib/product-variant-channel/repository/mikro-orm-product-variant-channel.repository';

export * from './lib/product-relation/product-relation.entity';
export * from './lib/product-relation/product-relation.service';
export * from './lib/product-relation/product-relation.controller';
export * from './lib/product-relation/dto';
export * from './lib/product-relation/repository/type-orm-product-relation.repository';
export * from './lib/product-relation/repository/mikro-orm-product-relation.repository';

export * from './lib/product-variant-media/product-variant-media.entity';
export * from './lib/product-variant-media/product-variant-media.service';
export * from './lib/product-variant-media/product-variant-media.controller';
export * from './lib/product-variant-media/dto';
export * from './lib/product-variant-media/repository/type-orm-product-variant-media.repository';
export * from './lib/product-variant-media/repository/mikro-orm-product-variant-media.repository';

export * from './lib/tag-product-variant/tag-product-variant.entity';
export * from './lib/tag-product-variant/tag-product-variant.service';
export * from './lib/tag-product-variant/tag-product-variant.controller';
export * from './lib/tag-product-variant/dto';
export * from './lib/tag-product-variant/repository/type-orm-tag-product-variant.repository';
export * from './lib/tag-product-variant/repository/mikro-orm-tag-product-variant.repository';

export * from './lib/catalog-item/catalog-item.service';
export * from './lib/product-variant-sale/product-variant-sale.service';

export * from './lib/item-master.types';

export * from './lib/brand/brand.entity';
export * from './lib/brand/brand-translation.entity';
export * from './lib/brand/brand.service';
export * from './lib/brand/brand.controller';
export * from './lib/brand/dto';
export * from './lib/brand/repository/type-orm-brand.repository';
export * from './lib/brand/repository/mikro-orm-brand.repository';
export * from './lib/brand/repository/type-orm-brand-translation.repository';
export * from './lib/brand/repository/mikro-orm-brand-translation.repository';

export * from './lib/manufacturer/manufacturer.entity';
export * from './lib/manufacturer/manufacturer.service';
export * from './lib/manufacturer/manufacturer.controller';
export * from './lib/manufacturer/dto';
export * from './lib/manufacturer/repository/type-orm-manufacturer.repository';
export * from './lib/manufacturer/repository/mikro-orm-manufacturer.repository';

export * from './lib/item-manufacturer-part/item-manufacturer-part.entity';
export * from './lib/item-manufacturer-part/repository/type-orm-item-manufacturer-part.repository';
export * from './lib/item-manufacturer-part/repository/mikro-orm-item-manufacturer-part.repository';

export * from './lib/item-barcode/item-barcode.entity';
export * from './lib/item-barcode/repository/type-orm-item-barcode.repository';
export * from './lib/item-barcode/repository/mikro-orm-item-barcode.repository';

export * from './lib/item-attribute/item-attribute.entity';
export * from './lib/item-attribute/item-attribute-translation.entity';
export * from './lib/item-attribute/item-attribute.service';
export * from './lib/item-attribute/item-attribute.controller';
export * from './lib/item-attribute/option-group-link.service';
export * from './lib/item-attribute/dto';
export * from './lib/item-attribute/repository/type-orm-item-attribute.repository';
export * from './lib/item-attribute/repository/mikro-orm-item-attribute.repository';
export * from './lib/item-attribute/repository/type-orm-item-attribute-translation.repository';
export * from './lib/item-attribute/repository/mikro-orm-item-attribute-translation.repository';

export * from './lib/item-attribute-value/item-attribute-value.entity';
export * from './lib/item-attribute-value/item-attribute-value-translation.entity';
export * from './lib/item-attribute-value/item-attribute-value.service';
export * from './lib/item-attribute-value/item-attribute-value.controller';
export * from './lib/item-attribute-value/dto';
export * from './lib/item-attribute-value/repository/type-orm-item-attribute-value.repository';
export * from './lib/item-attribute-value/repository/mikro-orm-item-attribute-value.repository';
export * from './lib/item-attribute-value/repository/type-orm-item-attribute-value-translation.repository';
export * from './lib/item-attribute-value/repository/mikro-orm-item-attribute-value-translation.repository';

export * from './lib/item-variant-attribute/item-variant-attribute.entity';
export * from './lib/item-variant-attribute/item-variant-attribute.service';
export * from './lib/item-variant-attribute/item-variant-attribute.controller';
export * from './lib/item-variant-attribute/variant-attribute-value.model';
export * from './lib/item-variant-attribute/dto';
export * from './lib/item-variant-attribute/repository/type-orm-item-variant-attribute.repository';
export * from './lib/item-variant-attribute/repository/mikro-orm-item-variant-attribute.repository';

export * from './lib/item-customer-code/item-customer-code.entity';
export * from './lib/item-customer-code/repository/type-orm-item-customer-code.repository';
export * from './lib/item-customer-code/repository/mikro-orm-item-customer-code.repository';

export * from './lib/item-code-alias/item-code-alias.entity';
export * from './lib/item-code-alias/repository/type-orm-item-code-alias.repository';
export * from './lib/item-code-alias/repository/mikro-orm-item-code-alias.repository';

export * from './lib/item-bundle/item-bundle.entity';
export * from './lib/item-bundle/repository/type-orm-item-bundle.repository';
export * from './lib/item-bundle/repository/mikro-orm-item-bundle.repository';

export * from './lib/item-bundle-component/item-bundle-component.entity';
export * from './lib/item-bundle-component/repository/type-orm-item-bundle-component.repository';
export * from './lib/item-bundle-component/repository/mikro-orm-item-bundle-component.repository';

export * from './lib/item-default/item-default.entity';
export * from './lib/item-default/repository/type-orm-item-default.repository';
export * from './lib/item-default/repository/mikro-orm-item-default.repository';

export * from './lib/item-completeness/item-completeness.entity';
export * from './lib/item-completeness/repository/type-orm-item-completeness.repository';
export * from './lib/item-completeness/repository/mikro-orm-item-completeness.repository';

export * from './lib/item-translation-draft/item-translation-draft.entity';
export * from './lib/item-translation-draft/repository/type-orm-item-translation-draft.repository';
export * from './lib/item-translation-draft/repository/mikro-orm-item-translation-draft.repository';
