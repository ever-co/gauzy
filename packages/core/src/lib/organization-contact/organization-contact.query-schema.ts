import type { ApiQueryFieldKind, ApiQuerySchema } from '../api/query-schema';

/**
 * The contact fields a list may filter by, with their kinds.
 *
 * The columns of the contact row the GraphQL contact list filters by (`OrganizationContactFilter`): members,
 * projects, tags and documents are collections the list read does not join, so they are not here either.
 */
const ORGANIZATION_CONTACT_FIELD_KINDS: Readonly<Record<string, ApiQueryFieldKind>> = {
	id: 'ID',
	name: 'STRING',
	primaryEmail: 'STRING',
	primaryPhone: 'STRING',
	inviteStatus: 'STRING',
	contactType: 'ENUM',
	imageUrl: 'STRING',
	userId: 'ID',
	channelId: 'ID',
	status: 'STRING',
	priceListId: 'ID',
	taxExempt: 'BOOLEAN',
	taxCategoryId: 'ID',
	budget: 'DECIMAL',
	budgetType: 'STRING',
	creditLimit: 'DECIMAL',
	creditUsed: 'DECIMAL',
	paymentTermsDays: 'NUMBER',
	loyaltyPoints: 'DECIMAL',
	defaultShippingAddressId: 'ID',
	defaultBillingAddressId: 'ID',
	acceptsMarketing: 'BOOLEAN',
	acquiredChannel: 'STRING',
	emailKey: 'STRING',
	externalId: 'STRING',
	partyKind: 'STRING',
	currency: 'STRING',
	paymentTermId: 'ID',
	taxRegistrationNumber: 'STRING',
	taxRegistrationScheme: 'STRING',
	taxRegimeId: 'ID',
	contactId: 'ID',
	imageId: 'ID',
	metadata: 'JSON',
	createdAt: 'DATE',
	updatedAt: 'DATE'
};

const ORGANIZATION_CONTACT_FIELDS = Object.keys(ORGANIZATION_CONTACT_FIELD_KINDS);

/**
 * What a contact list may be filtered, sorted and selected by through the query protocol.
 *
 * The same fields as the GraphQL contact list, whose inputs `schema/organization-contact.type.gql` declares by hand;
 * the contract gate holds the two to one list. The contact routes do not read this declaration: they answer as they
 * did.
 */
export const organizationContactQuerySchema: ApiQuerySchema = {
	resource: 'organizationContact',
	filterable: ORGANIZATION_CONTACT_FIELDS,
	sortable: [
		'createdAt',
		'updatedAt',
		'name',
		'primaryEmail',
		'contactType',
		'status',
		'creditLimit',
		'loyaltyPoints'
	],
	selectable: ORGANIZATION_CONTACT_FIELDS,
	expandable: [],
	searchable: ['name', 'primaryEmail', 'primaryPhone'],
	defaultSort: ['-createdAt', '-id'],
	kinds: ORGANIZATION_CONTACT_FIELD_KINDS,
	graphqlInputsDeclaredIn: 'packages/core/src/lib/organization-contact/schema/organization-contact.type.gql'
};
