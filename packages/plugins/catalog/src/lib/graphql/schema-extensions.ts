import { gql } from 'graphql-tag';

/**
 * The catalog plugin's contribution to the platform schema.
 *
 * The type names are the concepts' own names, and a field name matches the entity property it is read
 * from, so a REST caller and a GraphQL caller read the same vocabulary. Two of the tables carry a name
 * that differs from their type on purpose: `product_channel` is served as `ProductPublication` and
 * `product_variant_channel` as `ProductVariantPublication`, because inside one schema a "publication"
 * is unambiguous while a "product channel" would read as the channel itself.
 */
export const schemaExtensions = gql`
	enum PublicationStatus {
		DRAFT
		ACTIVE
		ARCHIVED
	}

	enum CollectionType {
		MANUAL
		RULE_BASED
		HYBRID
	}

	enum ProductRelationType {
		RELATED
		UPSELL
		CROSS_SELL
		ACCESSORY
		SPARE_PART
	}

	type Collection {
		id: ID!
		name: String!
		slug: String!
		description: String
		type: CollectionType!
		status: PublicationStatus!
		sortOrder: Int!
		isFeatured: Boolean!
		startsAt: DateTime
		endsAt: DateTime
		"""
		The earliest \`publishedAt\` among the collection's current channel publications (each keeps the instant
		it first became ACTIVE). Null when no current channel publication carries one. The collection has no such
		column of its own; the date is per channel.
		"""
		publishedAt: DateTime
		"Id of the hero image, under the name the entity and the REST routes give it."
		imageId: ID
		"The earlier name of \`imageId\`, answered from the same column."
		imageAssetId: ID @deprecated(reason: "Use imageId; removal planned for 0.3.0")
		parentId: ID
		customerId: ID
		parent: Collection
		children: [Collection!]
		products: [CollectionProduct!]
		variants: [CollectionVariant!]
		"Where the collection is published: its channel publication rows, under the entity's name."
		channels: [CollectionChannel!]
		"The earlier name of \`channels\`, answered from the same rows."
		channelPublications: [CollectionChannel!] @deprecated(reason: "Use channels; removal planned for 0.3.0")
		metadata: JSON
		createdAt: DateTime!
		updatedAt: DateTime!
	}

	type CollectionProduct {
		id: ID!
		collectionId: ID!
		productId: ID!
		position: Int!
		addedAt: DateTime!
		collection: Collection
		product: Product
		createdAt: DateTime!
		updatedAt: DateTime!
	}

	type CollectionVariant {
		id: ID!
		collectionId: ID!
		variantId: ID!
		position: Int!
		addedAt: DateTime!
		collection: Collection
		variant: ProductVariant
		createdAt: DateTime!
		updatedAt: DateTime!
	}

	type CollectionChannel {
		id: ID!
		collectionId: ID!
		channelId: ID!
		status: PublicationStatus!
		publishedAt: DateTime
		collection: Collection
		createdAt: DateTime!
		updatedAt: DateTime!
	}

	type ProductPublication {
		id: ID!
		productId: ID!
		channelId: ID!
		status: PublicationStatus!
		publishedAt: DateTime
		unpublishedAt: DateTime
		sortOrder: Int!
		isFeatured: Boolean!
		product: Product
		createdAt: DateTime!
		updatedAt: DateTime!
	}

	type ProductVariantPublication {
		id: ID!
		variantId: ID!
		channelId: ID!
		status: PublicationStatus!
		publishedAt: DateTime
		unpublishedAt: DateTime
		sortOrder: Int!
		variant: ProductVariant
		createdAt: DateTime!
		updatedAt: DateTime!
	}

	type ProductRelation {
		id: ID!
		productId: ID!
		relatedProductId: ID!
		type: ProductRelationType!
		position: Int!
		product: Product
		relatedProduct: Product
		createdAt: DateTime!
		updatedAt: DateTime!
	}

	type ProductVariantMedia {
		id: ID!
		variantId: ID!
		imageAssetId: ID!
		position: Int!
		isPrimary: Boolean!
		variant: ProductVariant
		imageAsset: ImageAsset
		createdAt: DateTime!
		updatedAt: DateTime!
	}

	type TagProductVariant {
		id: ID!
		productVariantId: ID!
		tagId: ID!
		productVariant: ProductVariant
		tag: Tag
		createdAt: DateTime!
		updatedAt: DateTime!
	}

	enum ItemAttributeKind {
		"One of the values of the attribute."
		LIST
		"A number between the minimum and the maximum, in steps."
		RANGE
		TEXT
	}

	"A brand of the items of an organization."
	type Brand {
		id: ID!
		"Held by one live brand of the organization."
		code: String!
		name: String!
		description: String
		website: String
		logoId: ID
		"Null on a row that was not read with it."
		logo: ImageAsset
		"Every language the brand has words in, whatever language the read asked for."
		translations: [BrandTranslation!]
		organizationId: ID
		createdAt: DateTime!
		updatedAt: DateTime!
	}

	type BrandTranslation {
		id: ID!
		languageCode: String!
		name: String!
		description: String
	}

	"A manufacturer of the items of an organization."
	type Manufacturer {
		id: ID!
		"Held by one live manufacturer of the organization."
		shortName: String!
		fullName: String
		website: String
		"The two letters of the country, as in DE."
		countryCode: String
		logoId: ID
		"Null on a row that was not read with it."
		logo: ImageAsset
		organizationId: ID
		createdAt: DateTime!
		updatedAt: DateTime!
	}

	"A property the variants of an organization differ by."
	type ItemAttribute {
		id: ID!
		"Held by one live attribute of the organization."
		code: String!
		name: String!
		kind: ItemAttributeKind!
		rangeMin: Decimal
		rangeMax: Decimal
		"The step from the minimum; none allows any number between the two."
		rangeStep: Decimal
		position: Int!
		"The values of a list attribute, to be sorted by their position. Null on a row that was not read with them."
		values: [ItemAttributeValue!]
		"Every language the attribute has a name in, whatever language the read asked for."
		translations: [ItemAttributeTranslation!]
		organizationId: ID
		createdAt: DateTime!
		updatedAt: DateTime!
	}

	type ItemAttributeTranslation {
		id: ID!
		languageCode: String!
		name: String!
	}

	"A value of a list attribute."
	type ItemAttributeValue {
		id: ID!
		attributeId: ID!
		value: String!
		"What the value adds to the code of a variant."
		abbreviation: String
		position: Int!
		"Every language the value has words in, whatever language the read asked for."
		translations: [ItemAttributeValueTranslation!]
		organizationId: ID
		createdAt: DateTime!
		updatedAt: DateTime!
	}

	type ItemAttributeValueTranslation {
		id: ID!
		languageCode: String!
		value: String!
	}

	"The number or the text a variant has of an attribute. Its list values are its options."
	type ItemVariantAttribute {
		id: ID!
		variantId: ID!
		attributeId: ID!
		numericValue: Decimal
		textValue: String
		"Null on a row that was not read with it."
		attribute: ItemAttribute
		organizationId: ID
		createdAt: DateTime!
		updatedAt: DateTime!
	}

	"What a variant is by one attribute, whatever the kind of the attribute."
	type VariantAttributeValue {
		attributeId: ID!
		code: String!
		"The name of the attribute."
		name: String!
		kind: ItemAttributeKind!
		numericValue: Decimal
		textValue: String
		"The chosen value of a list attribute."
		attributeValueId: ID
		"The words of the chosen value."
		value: String
		"The option through which the variant has the chosen value."
		optionId: ID
	}

	type CollectionVariantConnection {
		"""The rows of this page, in the order the service returned them."""
		nodes: [CollectionVariant!]!
		edges: [CollectionVariantEdge!]!
		"""How many rows the filters match, in total rather than in this page."""
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"""One collection variant inside a page, with the cursor that addresses it."""
	type CollectionVariantEdge {
		cursor: String!
		node: CollectionVariant!
	}

	type CollectionChannelConnection {
		"""The rows of this page, in the order the service returned them."""
		nodes: [CollectionChannel!]!
		edges: [CollectionChannelEdge!]!
		"""How many rows the filters match, in total rather than in this page."""
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"""One collection channel inside a page, with the cursor that addresses it."""
	type CollectionChannelEdge {
		cursor: String!
		node: CollectionChannel!
	}

	type TagProductVariantConnection {
		"""The rows of this page, in the order the service returned them."""
		nodes: [TagProductVariant!]!
		edges: [TagProductVariantEdge!]!
		"""How many rows the filters match, in total rather than in this page."""
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"""One tag product variant inside a page, with the cursor that addresses it."""
	type TagProductVariantEdge {
		cursor: String!
		node: TagProductVariant!
	}

	type CollectionConnection {
		"""The rows of this page, in the order the service returned them."""
		nodes: [Collection!]!
		edges: [CollectionEdge!]!
		"""How many rows the filters match, in total rather than in this page."""
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"""One collection inside a page, with the cursor that addresses it."""
	type CollectionEdge {
		cursor: String!
		node: Collection!
	}

	type CollectionProductConnection {
		"""The rows of this page, in the order the service returned them."""
		nodes: [CollectionProduct!]!
		edges: [CollectionProductEdge!]!
		"""How many rows the filters match, in total rather than in this page."""
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"""One collection product inside a page, with the cursor that addresses it."""
	type CollectionProductEdge {
		cursor: String!
		node: CollectionProduct!
	}

	type ProductPublicationConnection {
		"""The rows of this page, in the order the service returned them."""
		nodes: [ProductPublication!]!
		edges: [ProductPublicationEdge!]!
		"""How many rows the filters match, in total rather than in this page."""
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"""One product publication inside a page, with the cursor that addresses it."""
	type ProductPublicationEdge {
		cursor: String!
		node: ProductPublication!
	}

	type ProductVariantPublicationConnection {
		"""The rows of this page, in the order the service returned them."""
		nodes: [ProductVariantPublication!]!
		edges: [ProductVariantPublicationEdge!]!
		"""How many rows the filters match, in total rather than in this page."""
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"""One product variant publication inside a page, with the cursor that addresses it."""
	type ProductVariantPublicationEdge {
		cursor: String!
		node: ProductVariantPublication!
	}

	type ProductRelationConnection {
		"""The rows of this page, in the order the service returned them."""
		nodes: [ProductRelation!]!
		edges: [ProductRelationEdge!]!
		"""How many rows the filters match, in total rather than in this page."""
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"""One product relation inside a page, with the cursor that addresses it."""
	type ProductRelationEdge {
		cursor: String!
		node: ProductRelation!
	}

	type ProductVariantMediaConnection {
		"""The rows of this page, in the order the service returned them."""
		nodes: [ProductVariantMedia!]!
		edges: [ProductVariantMediaEdge!]!
		"""How many rows the filters match, in total rather than in this page."""
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"""One product variant media inside a page, with the cursor that addresses it."""
	type ProductVariantMediaEdge {
		cursor: String!
		node: ProductVariantMedia!
	}

	type BrandConnection {
		"""The rows of this page, in the order the service returned them."""
		nodes: [Brand!]!
		edges: [BrandEdge!]!
		"""How many rows the filters match, in total rather than in this page."""
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"""One brand inside a page, with the cursor that addresses it."""
	type BrandEdge {
		cursor: String!
		node: Brand!
	}

	type ManufacturerConnection {
		"""The rows of this page, in the order the service returned them."""
		nodes: [Manufacturer!]!
		edges: [ManufacturerEdge!]!
		"""How many rows the filters match, in total rather than in this page."""
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"""One manufacturer inside a page, with the cursor that addresses it."""
	type ManufacturerEdge {
		cursor: String!
		node: Manufacturer!
	}

	type ItemAttributeConnection {
		"""The rows of this page, in the order the service returned them."""
		nodes: [ItemAttribute!]!
		edges: [ItemAttributeEdge!]!
		"""How many rows the filters match, in total rather than in this page."""
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"""One item attribute inside a page, with the cursor that addresses it."""
	type ItemAttributeEdge {
		cursor: String!
		node: ItemAttribute!
	}

	type ItemAttributeValueConnection {
		"""The rows of this page, in the order the service returned them."""
		nodes: [ItemAttributeValue!]!
		edges: [ItemAttributeValueEdge!]!
		"""How many rows the filters match, in total rather than in this page."""
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"""One item attribute value inside a page, with the cursor that addresses it."""
	type ItemAttributeValueEdge {
		cursor: String!
		node: ItemAttributeValue!
	}

	type ItemVariantAttributeConnection {
		"""The rows of this page, in the order the service returned them."""
		nodes: [ItemVariantAttribute!]!
		edges: [ItemVariantAttributeEdge!]!
		"""How many rows the filters match, in total rather than in this page."""
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"""One item variant attribute inside a page, with the cursor that addresses it."""
	type ItemVariantAttributeEdge {
		cursor: String!
		node: ItemVariantAttribute!
	}

	type ProductOptionGroupConnection {
		"""The rows of this page, in the order the service returned them."""
		nodes: [ProductOptionGroup!]!
		edges: [ProductOptionGroupEdge!]!
		"""How many rows the filters match, in total rather than in this page."""
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"""One option group inside a page, with the cursor that addresses it."""
	type ProductOptionGroupEdge {
		cursor: String!
		node: ProductOptionGroup!
	}

	input CollectionFilter {
		id: ID
		slug: String
		type: CollectionType
		status: PublicationStatus
		parentId: ID
		customerId: ID
		isFeatured: Boolean
	}

	input CollectionSort {
		field: String!
		direction: String
	}

	input CollectionProductFilter {
		collectionId: ID
		productId: ID
	}

	input CollectionVariantFilter {
		collectionId: ID
		variantId: ID
	}

	input CollectionChannelFilter {
		collectionId: ID
		channelId: ID
		status: PublicationStatus
	}

	input TagProductVariantFilter {
		productVariantId: ID
		tagId: ID
	}

	input ProductPublicationFilter {
		productId: ID
		channelId: ID
		status: PublicationStatus
	}

	input ProductVariantPublicationFilter {
		variantId: ID
		channelId: ID
		status: PublicationStatus
	}

	input ProductRelationFilter {
		productId: ID
		relatedProductId: ID
		type: ProductRelationType
	}

	input ProductVariantMediaFilter {
		variantId: ID
		imageAssetId: ID
	}

	input BrandFilter {
		id: ID
		code: String
	}

	input ManufacturerFilter {
		id: ID
		shortName: String
		countryCode: String
	}

	input ItemAttributeFilter {
		id: ID
		code: String
		kind: ItemAttributeKind
	}

	input ItemVariantAttributeFilter {
		id: ID
		variantId: ID
		attributeId: ID
	}

	input CreateCollectionInput {
		name: String!
		slug: String!
		description: String
		type: CollectionType
		status: PublicationStatus
		sortOrder: Int
		isFeatured: Boolean
		startsAt: DateTime
		endsAt: DateTime
		"Id of the hero image."
		imageId: ID
		"The earlier name of \`imageId\`; \`imageId\` wins when both are stated."
		imageAssetId: ID @deprecated(reason: "Use imageId; removal planned for 0.3.0")
		parentId: ID
		customerId: ID
		metadata: JSON
	}

	input UpdateCollectionInput {
		name: String
		slug: String
		description: String
		type: CollectionType
		status: PublicationStatus
		sortOrder: Int
		isFeatured: Boolean
		startsAt: DateTime
		endsAt: DateTime
		"Id of the hero image."
		imageId: ID
		"The earlier name of \`imageId\`; \`imageId\` wins when both are stated."
		imageAssetId: ID @deprecated(reason: "Use imageId; removal planned for 0.3.0")
		parentId: ID
		metadata: JSON
	}

	input BrandTranslationInput {
		languageCode: String!
		name: String!
		description: String
	}

	input CreateBrandInput {
		code: String!
		"The name in the default language."
		name: String!
		description: String
		website: String
		"An image asset; null removes the logo."
		logoId: ID
		"Every translation the record keeps: a language left out of a stated list is removed."
		translations: [BrandTranslationInput!]
		"The caller's organization when it is not stated. A record stays in its organization."
		organizationId: ID
	}

	input UpdateBrandInput {
		code: String
		"The name in the default language."
		name: String
		description: String
		website: String
		"An image asset; null removes the logo."
		logoId: ID
		"Every translation the record keeps: a language left out of a stated list is removed."
		translations: [BrandTranslationInput!]
		"The caller's organization when it is not stated. A record stays in its organization."
		organizationId: ID
	}

	input CreateManufacturerInput {
		shortName: String!
		fullName: String
		website: String
		countryCode: String
		"An image asset; null removes the logo."
		logoId: ID
		"The caller's organization when it is not stated. A record stays in its organization."
		organizationId: ID
	}

	input UpdateManufacturerInput {
		shortName: String
		fullName: String
		website: String
		countryCode: String
		"An image asset; null removes the logo."
		logoId: ID
		"The caller's organization when it is not stated. A record stays in its organization."
		organizationId: ID
	}

	input ItemAttributeTranslationInput {
		languageCode: String!
		name: String!
	}

	input CreateItemAttributeInput {
		code: String!
		"The name in the default language."
		name: String!
		kind: ItemAttributeKind!
		rangeMin: Decimal
		rangeMax: Decimal
		rangeStep: Decimal
		position: Int
		"Every translation the record keeps: a language left out of a stated list is removed."
		translations: [ItemAttributeTranslationInput!]
		"The caller's organization when it is not stated. A record stays in its organization."
		organizationId: ID
	}

	input UpdateItemAttributeInput {
		code: String
		"The name in the default language."
		name: String
		kind: ItemAttributeKind
		rangeMin: Decimal
		rangeMax: Decimal
		rangeStep: Decimal
		position: Int
		"Every translation the record keeps: a language left out of a stated list is removed."
		translations: [ItemAttributeTranslationInput!]
		"The caller's organization when it is not stated. A record stays in its organization."
		organizationId: ID
	}

	input ItemAttributeValueTranslationInput {
		languageCode: String!
		value: String!
	}

	input CreateItemAttributeValueInput {
		"The value in the default language."
		value: String!
		abbreviation: String
		"None puts a new value last."
		position: Int
		"Every translation the record keeps: a language left out of a stated list is removed."
		translations: [ItemAttributeValueTranslationInput!]
	}

	input UpdateItemAttributeValueInput {
		"The value in the default language."
		value: String
		abbreviation: String
		"None puts a new value last."
		position: Int
		"Every translation the record keeps: a language left out of a stated list is removed."
		translations: [ItemAttributeValueTranslationInput!]
	}

	"The number of a range attribute, or the text of a text attribute."
	input CreateItemVariantAttributeInput {
		variantId: ID!
		attributeId: ID!
		numericValue: Decimal
		textValue: String
	}

	input UpdateItemVariantAttributeInput {
		numericValue: Decimal
		textValue: String
	}

	"What a variant is by one attribute. Without a value, or with null, the variant no longer has one."
	input VariantAttributeValueInput {
		attributeId: ID!
		numericValue: Decimal
		textValue: String
		"One of the values of a list attribute."
		attributeValueId: ID
	}

	input SetItemVariantAttributesInput {
		"An attribute that is not in the list keeps its value."
		values: [VariantAttributeValueInput!]!
	}

	input CreateProductRelationInput {
		productId: ID!
		relatedProductId: ID!
		type: ProductRelationType
		position: Int
	}

	input UpdateProductRelationInput {
		type: ProductRelationType
		position: Int
	}

	input CollectionChannelInput {
		channelId: ID!
		status: PublicationStatus!
		publishedAt: DateTime
	}

	# One collection publication row's writable surface: every member optional, because an update states what
	# changed — what UpdateCollectionChannelDTO declares on PUT /collection-channels/:id, less the row's
	# business key (the collection and the channel), which a row update does not move.
	input UpdateCollectionChannelInput {
		status: PublicationStatus
		publishedAt: DateTime
	}

	input ProductVariantPublicationInput {
		channelId: ID!
		status: PublicationStatus!
		publishedAt: DateTime
	}

	input ProductVariantMediaInput {
		imageAssetId: ID!
		position: Int
		isPrimary: Boolean
	}

	# The two publication rows' writable surface: every member optional, because an update states what
	# changed rather than restating the row — which is what UpdateProductChannelDTO and
	# UpdateProductVariantChannelDTO declare on the REST route each one mirrors.
	input UpdateProductPublicationInput {
		status: PublicationStatus
		publishedAt: DateTime
		unpublishedAt: DateTime
		sortOrder: Int
		isFeatured: Boolean
	}

	input UpdateProductVariantPublicationInput {
		status: PublicationStatus
		publishedAt: DateTime
		unpublishedAt: DateTime
		sortOrder: Int
	}

	# The catalog's lists take the page in either of the protocol's two spellings and refuse a request that
	# states both: PageInput walks by cursor, limit/offset walks by position — where offset is the row to
	# start at, which is what the name says and what the connection's boundary reports back.
	extend type Query {
		collections(filter: CollectionFilter, page: PageInput, limit: Int, offset: Int, withDeleted: Boolean): CollectionConnection!
		collection(id: ID!): Collection
		collectionBySlug(slug: String!): Collection
		collectionProducts(filter: CollectionProductFilter, page: PageInput, limit: Int, offset: Int, withDeleted: Boolean): CollectionProductConnection!
		collectionVariants(filter: CollectionVariantFilter, page: PageInput, limit: Int, offset: Int, withDeleted: Boolean): CollectionVariantConnection!
		collectionChannels(filter: CollectionChannelFilter, page: PageInput, limit: Int, offset: Int, withDeleted: Boolean): CollectionChannelConnection!
		productVariantFacets(
			filter: TagProductVariantFilter
			page: PageInput
			limit: Int
			offset: Int
			withDeleted: Boolean
		): TagProductVariantConnection!
		productPublications(filter: ProductPublicationFilter, page: PageInput, limit: Int, offset: Int, withDeleted: Boolean): ProductPublicationConnection!
		productPublication(id: ID!): ProductPublication
		productVariantPublications(
			filter: ProductVariantPublicationFilter
			page: PageInput
			limit: Int
			offset: Int
			withDeleted: Boolean
		): ProductVariantPublicationConnection!
		productRelations(filter: ProductRelationFilter, page: PageInput, limit: Int, offset: Int, withDeleted: Boolean): ProductRelationConnection!
		productRelation(id: ID!): ProductRelation
		productVariantMedia(filter: ProductVariantMediaFilter, page: PageInput, limit: Int, offset: Int, withDeleted: Boolean): ProductVariantMediaConnection!
		"""
		One gallery row, or null when there is none. Named \`productVariantMediaItem\` because
		\`productVariantMedia\` is the list and GraphQL allows one field per name on a type.
		"""
		productVariantMediaItem(id: ID!): ProductVariantMedia
		"The reads below that take a language answer in the default language where a word is missing."
		brands(filter: BrandFilter, language: String, page: PageInput, limit: Int, offset: Int, withDeleted: Boolean): BrandConnection!
		brand(id: ID!, language: String): Brand
		manufacturers(filter: ManufacturerFilter, page: PageInput, limit: Int, offset: Int, withDeleted: Boolean): ManufacturerConnection!
		manufacturer(id: ID!): Manufacturer
		itemAttributes(filter: ItemAttributeFilter, language: String, page: PageInput, limit: Int, offset: Int, withDeleted: Boolean): ItemAttributeConnection!
		itemAttribute(id: ID!, language: String): ItemAttribute
		"The option groups whose options follow the values of the attribute."
		itemAttributeOptionGroups(
			attributeId: ID!
			page: PageInput
			limit: Int
			offset: Int
			withDeleted: Boolean
		): ProductOptionGroupConnection!
		itemAttributeValues(attributeId: ID!, language: String, page: PageInput, limit: Int, offset: Int, withDeleted: Boolean): ItemAttributeValueConnection!
		itemAttributeValue(attributeId: ID!, id: ID!, language: String): ItemAttributeValue
		itemVariantAttributes(filter: ItemVariantAttributeFilter, page: PageInput, limit: Int, offset: Int, withDeleted: Boolean): ItemVariantAttributeConnection!
		itemVariantAttribute(id: ID!): ItemVariantAttribute
		"Everything one variant is by the attributes of every kind, its list values included."
		itemVariantAttributesByVariant(variantId: ID!, language: String): [VariantAttributeValue!]!
	}

	extend type Mutation {
		createCollection(input: CreateCollectionInput!): Collection!
		updateCollection(id: ID!, input: UpdateCollectionInput!): Collection!
		deleteCollection(id: ID!): Boolean!
		"Retires a collection recoverably, so the membership and the channels that name it keep their class."
		softDeleteCollection(id: ID!): Collection!
		"Restores a soft-deleted collection."
		recoverCollection(id: ID!): Collection!
		addCollectionProducts(collectionId: ID!, productIds: [ID!]!): [CollectionProduct!]!
		removeCollectionProducts(collectionId: ID!, productIds: [ID!]!): [CollectionProduct!]!
		"Writes the whole product set of a collection in one call, in order — the set route's own operation."
		replaceCollectionProducts(collectionId: ID!, productIds: [ID!]!): [CollectionProduct!]!
		"Retires one collection membership recoverably, so the product stays curated into the collection."
		softDeleteCollectionProduct(id: ID!): CollectionProduct!
		"Restores a soft-deleted collection membership."
		recoverCollectionProduct(id: ID!): CollectionProduct!
		addCollectionVariants(collectionId: ID!, variantIds: [ID!]!): [CollectionVariant!]!
		"Writes the whole variant set of a collection in one call, which is the operation the service defines."
		replaceCollectionVariants(collectionId: ID!, variantIds: [ID!]!): [CollectionVariant!]!
		removeCollectionVariants(collectionId: ID!, variantIds: [ID!]!): [CollectionVariant!]!
		"Retires one collection variant membership recoverably, so the variant keeps its place in the collection."
		softDeleteCollectionVariant(id: ID!): CollectionVariant!
		"Restores a soft-deleted collection variant membership."
		recoverCollectionVariant(id: ID!): CollectionVariant!
		attachProductVariantFacets(variantId: ID!, tagIds: [ID!]!): [TagProductVariant!]!
		detachProductVariantFacets(variantId: ID!, tagIds: [ID!]!): [TagProductVariant!]!
		"Retires one facet recoverably, so the variant keeps the tag it is filtered under."
		softDeleteTagProductVariant(id: ID!): TagProductVariant!
		"Restores a soft-deleted facet."
		recoverTagProductVariant(id: ID!): TagProductVariant!
		assignCollectionChannel(collectionId: ID!, input: CollectionChannelInput!): [CollectionChannel!]!
		"Updates one collection publication row - its status or its date - as PUT /collection-channels/:id does."
		updateCollectionChannel(id: ID!, input: UpdateCollectionChannelInput!): CollectionChannel!
		unassignCollectionChannel(collectionId: ID!, channelId: ID!): [CollectionChannel!]!
		"Retires one collection publication recoverably, so the placement keeps its status and its date."
		softDeleteCollectionChannel(id: ID!): CollectionChannel!
		"Restores a soft-deleted collection publication."
		recoverCollectionChannel(id: ID!): CollectionChannel!
		publishProduct(productId: ID!, channelIds: [ID!]!, publishedAt: DateTime): [ProductPublication!]!
		unpublishProduct(productId: ID!, channelIds: [ID!]!, unpublishedAt: DateTime): [ProductPublication!]!
		"Updates one product publication: its status, its dates and its place in the channel's listing."
		updateProductChannel(id: ID!, input: UpdateProductPublicationInput!): ProductPublication!
		"Retires one product publication recoverably, so the placement keeps its status and its date."
		softDeleteProductChannel(id: ID!): ProductPublication!
		"Restores a soft-deleted product publication."
		recoverProductChannel(id: ID!): ProductPublication!
		publishProductVariant(
			variantId: ID!
			input: [ProductVariantPublicationInput!]!
		): [ProductVariantPublication!]!
		unpublishProductVariant(variantId: ID!, channelIds: [ID!]!): [ProductVariantPublication!]!
		"Updates one variant publication: its status, its dates and its place in the channel's listing."
		updateProductVariantChannel(id: ID!, input: UpdateProductVariantPublicationInput!): ProductVariantPublication!
		"Retires one variant publication recoverably, so the placement keeps its status and its date."
		softDeleteProductVariantChannel(id: ID!): ProductVariantPublication!
		"Restores a soft-deleted variant publication."
		recoverProductVariantChannel(id: ID!): ProductVariantPublication!
		createProductRelation(input: CreateProductRelationInput!): ProductRelation!
		updateProductRelation(id: ID!, input: UpdateProductRelationInput!): ProductRelation!
		deleteProductRelation(id: ID!): Boolean!
		"Retires a relation recoverably, so the two products keep the recommendation between them."
		softDeleteProductRelation(id: ID!): ProductRelation!
		"Restores a soft-deleted relation."
		recoverProductRelation(id: ID!): ProductRelation!
		attachProductVariantMedia(variantId: ID!, input: [ProductVariantMediaInput!]!): [ProductVariantMedia!]!
		reorderProductVariantMedia(variantId: ID!, imageAssetIds: [ID!]!): [ProductVariantMedia!]!
		detachProductVariantMedia(variantId: ID!, imageAssetId: ID!): [ProductVariantMedia!]!
		"Retires one gallery row recoverably, so the gallery keeps its order and its thumbnail."
		softDeleteProductVariantMedia(id: ID!): ProductVariantMedia!
		"Restores a soft-deleted gallery row."
		recoverProductVariantMedia(id: ID!): ProductVariantMedia!
		createBrand(input: CreateBrandInput!): Brand!
		updateBrand(id: ID!, input: UpdateBrandInput!): Brand!
		deleteBrand(id: ID!): Boolean!
		"Retires a brand recoverably."
		softDeleteBrand(id: ID!): Brand!
		"Restores a soft-deleted brand."
		recoverBrand(id: ID!): Brand!
		createManufacturer(input: CreateManufacturerInput!): Manufacturer!
		updateManufacturer(id: ID!, input: UpdateManufacturerInput!): Manufacturer!
		deleteManufacturer(id: ID!): Boolean!
		"Retires a manufacturer recoverably."
		softDeleteManufacturer(id: ID!): Manufacturer!
		"Restores a soft-deleted manufacturer."
		recoverManufacturer(id: ID!): Manufacturer!
		createItemAttribute(input: CreateItemAttributeInput!): ItemAttribute!
		updateItemAttribute(id: ID!, input: UpdateItemAttributeInput!): ItemAttribute!
		deleteItemAttribute(id: ID!): Boolean!
		"Retires an attribute recoverably."
		softDeleteItemAttribute(id: ID!): ItemAttribute!
		"Restores a soft-deleted attribute."
		recoverItemAttribute(id: ID!): ItemAttribute!
		"Makes the options of an item's option group follow the values of a list attribute."
		linkOptionGroup(attributeId: ID!, groupId: ID!): ProductOptionGroup!
		"Lets an option group keep its options as its own."
		unlinkOptionGroup(attributeId: ID!, groupId: ID!): ProductOptionGroup!
		createItemAttributeValue(attributeId: ID!, input: CreateItemAttributeValueInput!): ItemAttributeValue!
		updateItemAttributeValue(attributeId: ID!, id: ID!, input: UpdateItemAttributeValueInput!): ItemAttributeValue!
		deleteItemAttributeValue(attributeId: ID!, id: ID!): Boolean!
		"Retires a value of an attribute recoverably."
		softDeleteItemAttributeValue(attributeId: ID!, id: ID!): ItemAttributeValue!
		"Restores a soft-deleted value of an attribute."
		recoverItemAttributeValue(attributeId: ID!, id: ID!): ItemAttributeValue!
		createItemVariantAttribute(input: CreateItemVariantAttributeInput!): ItemVariantAttribute!
		updateItemVariantAttribute(id: ID!, input: UpdateItemVariantAttributeInput!): ItemVariantAttribute!
		deleteItemVariantAttribute(id: ID!): Boolean!
		"Retires the number or the text of a variant recoverably."
		softDeleteItemVariantAttribute(id: ID!): ItemVariantAttribute!
		"Restores the soft-deleted number or text of a variant."
		recoverItemVariantAttribute(id: ID!): ItemVariantAttribute!
		"Sets what one variant is by the stated attributes, all of them or none."
		setItemVariantAttributes(variantId: ID!, input: SetItemVariantAttributesInput!): [VariantAttributeValue!]!
	}

	extend type Subscription {
		collectionChanged(id: ID): Collection!
		productPublished(productId: ID, channelId: ID): ProductPublication!
		productUnpublished(productId: ID, channelId: ID): ProductPublication!
	}
`;
