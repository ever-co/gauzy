import { IContact, IDeal, IOrganizationContact, IPipeline, IPipelineStage } from '@gauzy/contracts';

/**
 * The columns the CRM adds to the records of today, and the one rule about them: only the CRM writes them.
 *
 * The routes that existed before the CRM return these columns with the record, and several of them hand a body on
 * without checking its members. A page that sends back the whole record it read would then write an old stage or an
 * old outcome over a newer one, and a caller who may edit a contact could mark it converted. Those routes therefore
 * drop the columns from what they are sent.
 */

/** The columns of a lead, a person or an organization on its contact record. */
export const ORGANIZATION_CONTACT_CRM_FIELDS = [
	'ownerUserId',
	'leadStageId',
	'leadScore',
	'leadTemperature',
	'qualification',
	'qualifiedAt',
	'qualifiedByUserId',
	'convertedAt',
	'convertedByUserId',
	'convertedDealId',
	'territoryId',
	'campaignId',
	'intake',
	'jobTitle',
	'companyName',
	'employeeBand',
	'annualRevenue',
	'annualRevenueCurrency',
	'socialLinks',
	'languageCode',
	'reference',
	'phoneKey',
	'websiteDomain',
	'nameKey'
] as const satisfies readonly (keyof IOrganizationContact)[];

/** The name parts of a person on the contact details. */
export const CONTACT_CRM_FIELDS = ['middleName', 'salutationId'] as const satisfies readonly (keyof IContact)[];

export const DEAL_CRM_FIELDS = [
	'ownerUserId',
	'dealTypeId',
	'sourceId',
	'campaignId',
	'territoryId',
	'sourceLeadId',
	'pipelineId',
	'lostAtStageId',
	'wonQuotationId',
	'amount',
	'currency',
	'probabilityPercent',
	'probabilitySetInStageId',
	'expectedCloseDate',
	'nextStepDueAt',
	'closedAt',
	'stageEnteredAt',
	'lastActivityAt',
	'outcome',
	'amountFromLines',
	'nextStep',
	'description',
	'lostNote',
	'reference',
	'externalId'
] as const satisfies readonly (keyof IDeal)[];

export const PIPELINE_CRM_FIELDS = ['kind', 'isDefault'] as const satisfies readonly (keyof IPipeline)[];

export const PIPELINE_STAGE_CRM_FIELDS = [
	'kind',
	'color',
	'probability',
	'staleAfterDays',
	'requiredFields'
] as const satisfies readonly (keyof IPipelineStage)[];

/** The body of a deal route without the columns of the CRM. */
export function withoutDealCrmFields<T>(body: T): T {
	return withoutFields(body, DEAL_CRM_FIELDS);
}

/** The body of a pipeline route without the columns of the CRM, on the pipeline and on each of its stages. */
export function withoutPipelineCrmFields<T>(body: T): T {
	return withNested(withoutFields(body, PIPELINE_CRM_FIELDS), 'stages', (stages) =>
		withoutFields(stages, PIPELINE_STAGE_CRM_FIELDS)
	);
}

/** Contact details without the columns of the CRM. */
export function withoutContactCrmFields<T>(contact: T): T {
	return withoutFields(contact, CONTACT_CRM_FIELDS);
}

/** The body of a route that writes contact details with its own record, such as a warehouse with its address. */
export function withoutNestedContactCrmFields<T>(body: T): T {
	return withNested(body, 'contact', withoutContactCrmFields);
}

/** The body of a contact route without the columns of the CRM, on the contact and on its details. */
export function withoutOrganizationContactCrmFields<T>(body: T): T {
	return withoutNestedContactCrmFields(withoutFields(body, ORGANIZATION_CONTACT_CRM_FIELDS));
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The value without `fields`; of a list, each item without them. A value that states none of them is returned as it
 * is, and the one that was sent is never changed.
 */
function withoutFields<T>(value: T, fields: readonly string[]): T {
	if (Array.isArray(value)) {
		return value.map((item) => withoutFields(item, fields)) as T;
	}
	if (!isRecord(value) || !fields.some((field) => field in value)) {
		return value;
	}
	return Object.fromEntries(Object.entries(value).filter(([name]) => !fields.includes(name))) as T;
}

/** The body, or each body of a list, with its member `name` changed. A body without the member is returned as it is. */
function withNested<T>(body: T, name: string, change: (member: unknown) => unknown): T {
	if (Array.isArray(body)) {
		return body.map((item) => withNested(item, name, change)) as T;
	}
	if (!isRecord(body) || !(name in body)) {
		return body;
	}
	const member = change(body[name]);
	return member === body[name] ? body : ({ ...body, [name]: member } as T);
}
