import { Logger, UnprocessableEntityException } from '@nestjs/common';
import { IOrganization, IOrganizationUpdateInput } from '@gauzy/contracts';

/**
 * The guards core consults before it updates or deletes an organization.
 *
 * A package that keeps rules about organizations (a currency that may no longer change, a group that still has
 * members, a deletion that must wait for a data run) binds its guard to this token: one guard, or a list where
 * several packages bring their own. Core asks every bound guard before it writes and refuses the change with what
 * each refusing guard answered. With nothing bound, nothing is asked and nothing is refused.
 */
export const ORGANIZATION_CHANGE_GUARDS = Symbol('ORGANIZATION_CHANGE_GUARDS');

/** The code of an update or a deletion of an organization that a bound guard refused. */
export const ORGANIZATION_CHANGE_REFUSED = 'ORGANIZATION_CHANGE_REFUSED';

/** How an organization is deleted. */
export enum OrganizationDeletionKind {
	/** Hidden, with what a person meets it through, until it is restored. */
	SOFT = 'SOFT',
	/** Removed for good. */
	PERMANENT = 'PERMANENT'
}

/** Why a guard refuses a change. */
export interface IOrganizationChangeRefusal {
	/** What a client branches on, e.g. `ORG_CURRENCY_LOCKED`. */
	code: string;
	/** What the person is told, with what to do instead. */
	message: string;
	/** What blocks the change: the counts, or the records that remain. */
	details?: Record<string, unknown>;
}

/** A guard over the changes of organizations; each step is optional. */
export interface IOrganizationChangeGuard {
	/**
	 * Asked before an update is written.
	 *
	 * @param before The organization as stored, with the contact it links.
	 * @param changes The update.
	 * @returns A refusal, or nothing to let the update through.
	 */
	beforeUpdate?(
		before: IOrganization,
		changes: IOrganizationUpdateInput
	): Promise<IOrganizationChangeRefusal | undefined>;

	/**
	 * Told after an update was written. A failure is logged: the update stays saved and is answered as saved.
	 *
	 * @param before The organization as it was stored, with the contact it linked.
	 * @param after The organization as stored now, with the contact it links.
	 */
	afterUpdate?(before: IOrganization, after: IOrganization): Promise<void>;

	/**
	 * Asked before an organization is deleted, softly or for good.
	 *
	 * @param organization The organization.
	 * @param kind How it is deleted.
	 * @returns A refusal, or nothing to let the deletion through.
	 */
	beforeDelete?(
		organization: IOrganization,
		kind: OrganizationDeletionKind
	): Promise<IOrganizationChangeRefusal | undefined>;
}

/** What a package binds to {@link ORGANIZATION_CHANGE_GUARDS}: one guard, or a list of them. */
export type OrganizationChangeGuards = IOrganizationChangeGuard | IOrganizationChangeGuard[];

const logger = new Logger('OrganizationChangeGuards');

/**
 * @param bound What is bound to {@link ORGANIZATION_CHANGE_GUARDS}, if anything.
 * @returns The bound guards, in order; none when nothing is bound.
 */
export function organizationChangeGuardsOf(
	bound: OrganizationChangeGuards | null | undefined
): IOrganizationChangeGuard[] {
	if (!bound) {
		return [];
	}
	if (Array.isArray(bound)) {
		return bound.filter(Boolean);
	}
	return [bound];
}

/**
 * Asks every guard in order and refuses the change with what each refusing guard answered.
 *
 * @param guards The guards.
 * @param ask What to ask one guard.
 * @throws UnprocessableEntityException (`ORGANIZATION_CHANGE_REFUSED`) with the refusals.
 */
async function refuseWhenAnyGuardRefuses(
	guards: IOrganizationChangeGuard[],
	ask: (guard: IOrganizationChangeGuard) => Promise<IOrganizationChangeRefusal | undefined> | undefined
): Promise<void> {
	const refusals: IOrganizationChangeRefusal[] = [];
	for (const guard of guards) {
		const refusal = await ask(guard);
		if (refusal) {
			refusals.push(refusal);
		}
	}
	if (refusals.length === 0) {
		return;
	}
	throw new UnprocessableEntityException({
		message: refusals.map((refusal) => refusal.message).join(' '),
		code: ORGANIZATION_CHANGE_REFUSED,
		refusals
	});
}

/**
 * Refuses an update of an organization that a bound guard refuses, before anything is written.
 *
 * @param bound What is bound to {@link ORGANIZATION_CHANGE_GUARDS}.
 * @param before The organization as stored, with the contact it links.
 * @param changes The update.
 * @throws UnprocessableEntityException (`ORGANIZATION_CHANGE_REFUSED`) with the refusals.
 */
export async function refuseOrganizationUpdate(
	bound: OrganizationChangeGuards | undefined,
	before: IOrganization,
	changes: IOrganizationUpdateInput
): Promise<void> {
	await refuseWhenAnyGuardRefuses(organizationChangeGuardsOf(bound), (guard) =>
		guard.beforeUpdate?.(before, changes)
	);
}

/**
 * Tells the bound guards that an organization was updated. The organization as stored now is read only when a
 * guard listens, and a failure is logged, never answered: the update is saved already.
 *
 * @param bound What is bound to {@link ORGANIZATION_CHANGE_GUARDS}.
 * @param before The organization as it was stored, with the contact it linked.
 * @param readAfter Reads the organization as stored now, with the contact it links.
 */
export async function notifyOrganizationUpdated(
	bound: OrganizationChangeGuards | undefined,
	before: IOrganization,
	readAfter: () => Promise<IOrganization>
): Promise<void> {
	const listeners = organizationChangeGuardsOf(bound).filter((guard) => typeof guard.afterUpdate === 'function');
	if (listeners.length === 0) {
		return;
	}
	let after: IOrganization;
	try {
		after = await readAfter();
	} catch (error) {
		logger.error(`Could not read organization ${before?.id} back for its change guards: ${error?.message}`);
		return;
	}
	for (const guard of listeners) {
		try {
			await guard.afterUpdate(before, after);
		} catch (error) {
			logger.error(`A change guard failed after organization ${before?.id} was updated: ${error?.message}`);
		}
	}
}

/**
 * Refuses a deletion of organizations that a bound guard refuses, before anything is deleted. The organizations are
 * read only when a guard is bound.
 *
 * @param bound What is bound to {@link ORGANIZATION_CHANGE_GUARDS}.
 * @param readOrganizations Reads the organizations the deletion names.
 * @param kind How they are deleted.
 * @throws UnprocessableEntityException (`ORGANIZATION_CHANGE_REFUSED`) with the refusals.
 */
export async function refuseOrganizationDeletion(
	bound: OrganizationChangeGuards | undefined,
	readOrganizations: () => Promise<IOrganization[]>,
	kind: OrganizationDeletionKind
): Promise<void> {
	const guards = organizationChangeGuardsOf(bound);
	if (guards.length === 0) {
		return;
	}
	const organizations = await readOrganizations();
	for (const organization of organizations) {
		await refuseWhenAnyGuardRefuses(guards, (guard) => guard.beforeDelete?.(organization, kind));
	}
}
