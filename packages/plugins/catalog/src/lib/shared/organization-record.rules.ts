import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EntityManager, EntityTarget, In, IsNull, ObjectLiteral } from 'typeorm';
import { ID } from '@gauzy/contracts';
import { RequestContext } from '@gauzy/core';

/** What a write may say about the organization of a record. */
export interface IOrganizationInput {
	organizationId?: ID;
	organization?: { id?: ID };
}

/**
 * The organization a new record belongs to: the one the write names, or else the caller's.
 *
 * @throws BadRequestException When neither names one.
 */
export function organizationOfNew(input: IOrganizationInput, noun: string): ID {
	const organizationId = input.organizationId ?? input.organization?.id ?? RequestContext.currentOrganizationId();
	if (!organizationId) {
		throw new BadRequestException(`Name the organization of the ${noun}.`);
	}
	return organizationId;
}

/**
 * A record stays in its organization: the rows that use it belong to that organization as well.
 *
 * @throws BadRequestException When the write names another organization.
 */
export function assertOrganizationKept(input: IOrganizationInput, organizationId: ID, noun: string): void {
	const stated = input.organizationId ?? input.organization?.id;
	if (stated && stated !== organizationId) {
		throw new BadRequestException(`The ${noun} cannot be moved to another organization.`);
	}
}

/**
 * A text that has to be there, without the spaces around it.
 *
 * @throws BadRequestException When it is missing or blank.
 */
export function requiredText(value: unknown, what: string): string {
	const text = typeof value === 'string' ? value.trim() : '';
	if (!text) {
		throw new BadRequestException(`State the ${what}.`);
	}
	return text;
}

/** An optional text without the spaces around it: a blank one clears the member, one not stated leaves it. */
export function optionalText(value: string | null | undefined): string | null | undefined {
	return typeof value === 'string' ? value.trim() || null : value;
}

/** The members a write states, so that an update leaves the others as they are. */
export function statedMembers<T extends object>(members: T): Partial<T> {
	return Object.fromEntries(Object.entries(members).filter(([, value]) => value !== undefined)) as Partial<T>;
}

/** How a list of names is told in a refusal: the first few, and how many more there are. */
export function namesInMessage(names: string[], shown = 5): string {
	const listed = names
		.slice(0, shown)
		.map((name) => `"${name}"`)
		.join(', ');
	return names.length > shown ? `${listed} and ${names.length - shown} more` : listed;
}

/**
 * Refuses rows that are not of the caller's tenant and the given organization, answering them as missing.
 *
 * The organization is the record's own and not the caller's: a tenant administrator works on the records of every
 * organization, and what a record refers to belongs with the record.
 *
 * @param tenantWide Whether the tenant's rows without an organization can be used too, as shared images are.
 * @throws NotFoundException When one of the rows is not there.
 */
export async function assertOfOrganization(
	manager: EntityManager,
	entity: EntityTarget<ObjectLiteral>,
	ids: ID[],
	organizationId: ID,
	what: string,
	{ tenantWide = false }: { tenantWide?: boolean } = {}
): Promise<void> {
	const unique = [...new Set(ids)];
	if (!unique.length) {
		return;
	}

	const row = { id: In(unique), tenantId: RequestContext.currentTenantId() };
	const where = [{ ...row, organizationId }, ...(tenantWide ? [{ ...row, organizationId: IsNull() }] : [])];

	if ((await manager.count(entity, { where: where as never })) < unique.length) {
		throw new NotFoundException(`The ${what} was not found.`);
	}
}
