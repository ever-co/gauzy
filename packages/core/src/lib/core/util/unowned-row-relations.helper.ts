import { ForbiddenException } from '@nestjs/common';
import { EntityMetadata, RelationMetadata } from 'typeorm';
import { RequestContext } from '../context/request-context';
import { normalizeRelationsToPaths } from '../utils';
import {
	ENTITIES_WITH_UNOWNED_ROWS,
	PUBLISHED_RELATIONS_OF_UNOWNED_ROWS,
	SERVER_BUILT_RELATIONS_OF_UNOWNED_ROWS
} from './unowned-row-relations.config';

const TENANT_COLUMN = 'tenantId';

/** The one entity without a `tenantId` whose related rows all belong to a single tenant: itself. */
const TENANT_ENTITY_NAME = 'Tenant';

const PATH_SEPARATOR = '.';

const OPERATOR_PREFIX = '$';

/** A character written as an escape inside a JSON or GraphQL string that has not been parsed yet. */
const ESCAPED_CHARACTER = /\\+u(?:\{([0-9a-f]{1,6})\}|([0-9a-f]{4}))/gi;

const LAST_CODE_POINT = 0x10ffff;

/** The parts of a read that can reach a related row without loading it. */
interface ReadConditions {
	readonly where?: unknown;
	readonly order?: unknown;
	readonly select?: unknown;
}

/** A relation that leaves a row no tenant owns for rows that belong to tenants. */
interface TenantCrossing {
	readonly owner: EntityMetadata;
	/** The path from the owner on, the crossing relation first. */
	readonly path: string;
	readonly startsTheRead: boolean;
}

/**
 * Refuses a requested relation that goes through a row no tenant owns to rows that belong to tenants.
 *
 * Reads are scoped at the row they start from, and a relation is joined without a scope of its own. That holds while
 * every row on the way belongs to the caller's tenant. A language, a feature or an integration belongs to no tenant,
 * so the rows joined to it (`language.organizationLanguages.organization`) are those of every tenant. A permission
 * cannot decide it either: it says what the caller may do in their own tenant.
 *
 * Reads made while no request is in progress (seeds, migrations, jobs) are left alone, as in
 * `assertSensitiveRelationsAllowed`: no client chose their relations.
 *
 * @param metadata The metadata of the entity the read starts from.
 * @param relations The requested `relations`, in any representation.
 * @throws ForbiddenException when a relation leaves the caller's tenant.
 */
export function assertRelationsStayInTenant(metadata: EntityMetadata | undefined, relations: unknown): void {
	const nothingToCheck = !metadata || !relations;
	if (nothingToCheck || !RequestContext.currentRequestContext()) {
		return;
	}

	for (const path of normalizeRelationsToPaths(relations)) {
		const crossing = findTenantCrossing(metadata, path);
		if (crossing && !isPublished(crossing) && !isServerBuilt(crossing)) {
			throw refusalOf(path);
		}
	}
}

/**
 * Refuses a filter, a sort or a select that goes through a row no tenant owns to rows that belong to tenants: the
 * answer would tell whether another tenant's row matches, without loading it.
 *
 * @param metadata The metadata of the entity the read starts from.
 * @param read The find options about to be issued (`where`, `order` and `select` are inspected).
 * @throws ForbiddenException when a condition leaves the caller's tenant.
 */
export function assertConditionsStayInTenant(metadata: EntityMetadata | undefined, read: unknown): void {
	const nothingToCheck = !metadata || !read || typeof read !== 'object';
	if (nothingToCheck || !RequestContext.currentRequestContext()) {
		return;
	}

	const { where, order, select } = read as ReadConditions;
	for (const path of relationPathsOf(metadata, where)) {
		const crossing = findTenantCrossing(metadata, path);
		if (crossing && !isServerBuilt(crossing)) {
			throw refusalOf(path);
		}
	}

	// A sort and a select on published rows say nothing the answer does not already show
	assertRelationsStayInTenant(metadata, relationPathsOf(metadata, order));
	assertRelationsStayInTenant(metadata, relationPathsOf(metadata, select));
}

function refusalOf(path: string): ForbiddenException {
	return new ForbiddenException(
		`Access to the relation '${path}' is forbidden. It leads from a shared record to the records of other tenants.`
	);
}

/** Follows a path over the entity metadata, up to the first relation that leaves a row no tenant owns. */
function findTenantCrossing(root: EntityMetadata, path: string): TenantCrossing | undefined {
	const segments = path.split(PATH_SEPARATOR);
	let owner = root;
	let start = 0;

	for (let index = 0; index < segments.length; index++) {
		// A relation of an embedded object is known by its whole property path (`customFields.owner`)
		const property = segments.slice(start, index + 1).join(PATH_SEPARATOR);
		const relation = owner.findRelationWithPropertyPath(property);
		const target = relation?.inverseEntityMetadata;
		if (!target) {
			continue;
		}

		const startsTheRead = start === 0;
		const leavesSharedRow = isSharedRow(owner) || mayLeaveUnownedRow(owner, relation, startsTheRead);
		if (leavesSharedRow && belongsToTenant(target)) {
			return { owner, path: segments.slice(start).join(PATH_SEPARATOR), startsTheRead };
		}

		owner = target;
		start = index + 1;
	}

	return undefined;
}

/** Whether every row of an entity is shared by the tenants. */
function isSharedRow(owner: EntityMetadata): boolean {
	return !belongsToTenant(owner) && owner.name !== TENANT_ENTITY_NAME;
}

/** Whether a relation lists what is linked to a row that may belong to no tenant, once another row led to it. */
function mayLeaveUnownedRow(owner: EntityMetadata, relation: RelationMetadata, startsTheRead: boolean): boolean {
	const listsRows = relation.isManyToMany || relation.isOneToMany;
	return !startsTheRead && listsRows && ENTITIES_WITH_UNOWNED_ROWS.has(owner.name);
}

function targetOf(owner: EntityMetadata, property: string): EntityMetadata | undefined {
	return owner.findRelationWithPropertyPath(property)?.inverseEntityMetadata;
}

function belongsToTenant(metadata: EntityMetadata): boolean {
	return metadata.columns?.some((column) => column.propertyName === TENANT_COLUMN) ?? false;
}

function isPublished(crossing: TenantCrossing): boolean {
	return crossing.startsTheRead && isListed(PUBLISHED_RELATIONS_OF_UNOWNED_ROWS, crossing);
}

function isServerBuilt(crossing: TenantCrossing): boolean {
	const [relation] = crossing.path.split(PATH_SEPARATOR);
	return isListed(SERVER_BUILT_RELATIONS_OF_UNOWNED_ROWS, crossing) && !requestNames(relation);
}

function isListed(table: Readonly<Record<string, readonly string[]>>, crossing: TenantCrossing): boolean {
	const entityName = crossing.owner.name;
	return Object.hasOwn(table, entityName) && table[entityName].includes(crossing.path);
}

/**
 * Whether the current request carries the name of a relation anywhere in its input: the query string, the route
 * parameters or the body, GraphQL documents and JSON sent inside a string included.
 */
function requestNames(relation: string): boolean {
	const request = RequestContext.currentRequest();
	const name = new RegExp(`\\b${relation}\\b`);
	const inputs: unknown[] = [request?.query, request?.params, request?.body];
	return inputs.some((input: unknown) => name.test(readableTextOf(input)));
}

function readableTextOf(input: unknown): string {
	const text = JSON.stringify(input) ?? '';
	return text.replace(ESCAPED_CHARACTER, (escape: string, braced?: string, plain?: string) => {
		const codePoint = Number.parseInt(braced ?? plain ?? '', 16);
		return codePoint <= LAST_CODE_POINT ? String.fromCodePoint(codePoint) : escape;
	});
}

/** The path of every relation a `where`, an `order` or a `select` reaches, in the object and the array form. */
export function relationPathsOf(root: EntityMetadata, condition: unknown): string[] {
	const paths = new Set<string>();
	collectRelationPaths({ owner: root, property: '', path: '' }, condition, paths, new Set<object>());
	return [...paths];
}

interface ConditionPosition {
	/** The entity whose properties are being read. */
	readonly owner: EntityMetadata;
	/** The embedded property entered since that entity, empty when there is none. */
	readonly property: string;
	/** The path from the start of the read. */
	readonly path: string;
}

function collectRelationPaths(
	position: ConditionPosition,
	node: unknown,
	paths: Set<string>,
	ancestors: Set<object>
): void {
	if (typeof node === 'string') {
		collectNamedPath(position, node, true, paths, ancestors);
		return;
	}

	if (typeof node !== 'object' || node === null) {
		return;
	}

	// Entities the server filters by may refer back to each other
	if (ancestors.has(node)) {
		return;
	}

	ancestors.add(node);
	if (Array.isArray(node)) {
		for (const item of node) {
			collectRelationPaths(position, item, paths, ancestors);
		}
	} else {
		collectNamedPaths(position, node, paths, ancestors);
	}
	ancestors.delete(node);
}

function collectNamedPaths(
	position: ConditionPosition,
	node: object,
	paths: Set<string>,
	ancestors: Set<object>
): void {
	for (const [key, value] of Object.entries(node)) {
		if (key.startsWith(OPERATOR_PREFIX)) {
			collectRelationPaths(position, value, paths, ancestors);
		} else {
			collectNamedPath(position, key, value, paths, ancestors);
		}
	}
}

/** Enters the property, or the dotted path, a condition names, then reads what it holds. */
function collectNamedPath(
	from: ConditionPosition,
	name: string,
	value: unknown,
	paths: Set<string>,
	ancestors: Set<object>
): void {
	let position = from;
	for (const segment of name.split(PATH_SEPARATOR)) {
		position = enter(position, segment);
		if (position.property === '') {
			paths.add(position.path);
		}
	}

	if (typeof value === 'object') {
		collectRelationPaths(position, value, paths, ancestors);
	}
}

function enter(position: ConditionPosition, segment: string): ConditionPosition {
	const property = joinPath(position.property, segment);
	const path = joinPath(position.path, segment);
	const target = targetOf(position.owner, property);
	if (target) {
		return { owner: target, property: '', path };
	}
	return { owner: position.owner, property, path };
}

function joinPath(prefix: string, segment: string): string {
	if (prefix === '') {
		return segment;
	}
	return `${prefix}${PATH_SEPARATOR}${segment}`;
}
