import { randomBytes } from "crypto";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { EntityMetadata, FindOptionsRelations, FindOptionsSelect } from "typeorm";
import { isEmpty, isNotEmpty } from "@gauzy/utils";
import { ID, IShareRule } from "@gauzy/contracts";
import { isHiddenColumn } from "../core/util/hidden-columns.helper";

/**
 * Field names that must never be exposed through a shared-entity link, regardless of the
 * caller-supplied share rules. Prevents a share from naming sensitive columns such as password
 * hashes or tokens (the filtered object is a plain literal, so class-transformer `@Exclude`
 * protections on the entity class do not apply here).
 */
export const SHARED_ENTITY_FORBIDDEN_FIELDS: ReadonlySet<string> = new Set([
    'hash',
    'password',
    'salt',
    'refreshToken',
    'code',
    'codeExpireAt',
    'emailToken',
    'emailVerifiedAt',
    'thirdPartyId',
    'twoFactorAuthenticationSecret',
    'twoFactorRecoveryCode'
]);

/** How many relation hops a share may traverse from the root entity. */
export const SHARED_ENTITY_MAX_RELATION_DEPTH = 2;

/**
 * The tenant/organization scope a share was created in; joined rows outside it are dropped.
 */
export interface ISharedEntityScope {
    tenantId: ID;
    organizationId?: ID;
}

/**
 * Validates `shareRules.relations` against the entity metadata: every hop must be a real relation,
 * every hop's TARGET must be tenant-scoped (carry a `tenantId` column), and the depth is bounded.
 *
 * Why: the token route is @Public() and only the ROOT row is tenant-scoped, so a share of an owned
 * Organization could pivot through a GLOBAL entity's inverse relations into every other tenant
 * (`Organization.featureOrganizations -> feature -> featureOrganizations -> tenant -> ...`,
 * `languages -> language -> organizationLanguages -> organization`, `reportOrganizations -> report
 * -> reportOrganizations`) — GHSA-gpg5-qwjc-8hqh / GHSA-cx2q-xmh2-pc38.
 *
 * @param metadata - Metadata of the entity the rules apply to (root, then each hop's target).
 * @param rules - The share rules to validate.
 * @param depth - Current depth (internal).
 */
export function assertShareRulesAreSafe(metadata: EntityMetadata, rules: IShareRule, depth = 0): void {
    if (!rules || typeof rules !== 'object') {
        throw new BadRequestException('shareRules must be an object');
    }
    if (!Array.isArray(rules.fields)) {
        throw new BadRequestException('shareRules.fields must be an array');
    }
    if (rules.relations === undefined || rules.relations === null) {
        return;
    }
    if (typeof rules.relations !== 'object' || Array.isArray(rules.relations)) {
        throw new BadRequestException('shareRules.relations must be an object');
    }
    if (!Object.keys(rules.relations).length) {
        return;
    }
    if (depth >= SHARED_ENTITY_MAX_RELATION_DEPTH) {
        throw new BadRequestException(
            `shareRules.relations may not be nested deeper than ${SHARED_ENTITY_MAX_RELATION_DEPTH} levels`
        );
    }
    for (const [relationName, subRules] of Object.entries(rules.relations)) {
        // A `null`/non-object sub-rule is not a harmless leaf: `buildSharedEntityRelations` turns it
        // into `relation: true`, which loads the WHOLE related row (and its own eager relations) with
        // no field allow-list and no further validation of what that hop reaches.
        if (!subRules || typeof subRules !== 'object' || Array.isArray(subRules)) {
            throw new BadRequestException(
                `shareRules.relations["${relationName}"] must be an object with a "fields" array`
            );
        }
        const relation = metadata.findRelationWithPropertyPath(relationName);
        if (!relation) {
            throw new BadRequestException(`Unknown relation "${relationName}" on ${metadata.name}`);
        }
        const target = relation.inverseEntityMetadata;
        // A hop into a global (tenant-less) entity — Tenant, Language, Feature, Report, Currency,
        // Country, Integration, ... — cannot be tenant-filtered and is where cross-tenant pivots start.
        if (!target.findColumnWithPropertyPath('tenantId')) {
            throw new ForbiddenException(
                `Relation "${relationName}" (${target.name}) is not tenant-scoped and cannot be shared`
            );
        }
        assertShareRulesAreSafe(target, subRules as IShareRule, depth + 1);
    }
}

/**
 * Refuses rules that name a column no link may publish, on the shared record or on any relation: a credential, a token,
 * a rate that only its own route answers (see {@link isHiddenColumn}). For new and edited rules; a link stored before
 * this check still opens, without those columns (see {@link publishableFields}).
 *
 * @param metadata - Metadata of the entity the rules apply to (root, then each hop's target).
 * @param rules - The share rules, already validated by {@link assertShareRulesAreSafe}.
 * @throws BadRequestException when a field is not a column name, or names a hidden column.
 */
export function assertShareFieldsArePublishable(metadata: EntityMetadata, rules: IShareRule): void {
    for (const field of rules.fields as unknown[]) {
        if (typeof field !== 'string') {
            throw new BadRequestException(`shareRules.fields of ${metadata.name} must be a list of field names`);
        }
        if (isHiddenColumn(metadata, field)) {
            throw new BadRequestException(
                `"${field}" of ${metadata.name} cannot be shared through a link. Remove it from shareRules.fields.`
            );
        }
    }
    for (const [relationName, subRules] of Object.entries(rules.relations ?? {})) {
        const target = metadata.findRelationWithPropertyPath(relationName).inverseEntityMetadata;
        assertShareFieldsArePublishable(target, subRules as IShareRule);
    }
}

/**
 * The fields of the rules a link publishes. The others are left out, so a link stored before a field was refused keeps
 * showing the rest. A field that is not a string would name a column once used as a key, past every check by name.
 *
 * @param rules - The share rules for the shared entity.
 * @param metadata - Metadata of the entity the rules apply to.
 */
function publishableFields(rules: IShareRule, metadata?: EntityMetadata): string[] {
    return (rules.fields as unknown[]).filter((field: unknown): field is string => {
        if (typeof field !== 'string' || SHARED_ENTITY_FORBIDDEN_FIELDS.has(field)) {
            return false;
        }
        return !metadata || !isHiddenColumn(metadata, field);
    });
}

/**
 * A related record that a field names (an image the shared record is always read with), without its hidden columns.
 * It is answered as a plain object, so the rules of its entity on what an answer leaves out do not apply by themselves.
 *
 * @param related - The related record, or records, as read.
 * @param metadata - Metadata of the related entity.
 */
function withoutHiddenColumns(related: any, metadata: EntityMetadata): any {
    if (Array.isArray(related)) {
        return related.map((row: any) => withoutHiddenColumns(row, metadata));
    }
    if (!related || typeof related !== 'object') {
        return related;
    }
    const kept: any = {};
    for (const key of publishableFields({ fields: Object.keys(related) }, metadata)) {
        const nested = metadata.findRelationWithPropertyPath(key)?.inverseEntityMetadata;
        kept[key] = nested ? withoutHiddenColumns(related[key], nested) : related[key];
    }
    return kept;
}

/**
 * Builds the select for the shared entity.
 *
 * @param rules - The share rules for the shared entity.
 * @param metadata - Metadata of the entity the rules apply to; when given, the tenant/organization
 * scope columns are always selected (never returned unless requested) so joined rows can be
 * filtered to the share's scope after the query — see {@link filterSharedEntity}.
 * @returns The select for the shared entity.
 */
export function buildSharedEntitySelect(rules: IShareRule, metadata?: EntityMetadata): FindOptionsSelect<any> {
    const select: FindOptionsSelect<any> = {
        id: true // Always include the primary key for TypeORM to work correctly
    };

    if (metadata?.findColumnWithPropertyPath('tenantId')) select['tenantId'] = true;
    if (metadata?.findColumnWithPropertyPath('organizationId')) select['organizationId'] = true;

    // Add the fields to the select (never expose forbidden/sensitive columns)
    for (const field of publishableFields(rules, metadata)) {
        select[field] = true;
    }

    // Add the relations to the select
    if (isNotEmpty(rules.relations)) {
        for (const [relation, subRules] of Object.entries(rules.relations)) {
            const target = metadata?.findRelationWithPropertyPath(relation)?.inverseEntityMetadata;
            // Fail CLOSED when a hop cannot be resolved: an unresolved target means `tenantId` is not
            // added to the nested select, and a joined row without a `tenantId` cannot be scope-checked
            // afterwards — on the @Public() token route that silently returns other tenants' rows.
            if (metadata && !target) {
                throw new BadRequestException(`Unknown relation "${relation}" on ${metadata.name}`);
            }
            select[relation] = buildSharedEntitySelect(subRules as IShareRule, target);
        }
    }

    // Return the select
    return select;
}

/**
 * Builds the relations for the shared entity.
 *
 * @param rules - The share rules for the shared entity.
 * @returns The relations for the shared entity.
 */
export function buildSharedEntityRelations(rules: IShareRule): FindOptionsRelations<any> {
    if (isEmpty(rules.relations)) return {};

    const relations: FindOptionsRelations<any> = {};

    // Add the relations to the relations
    for (const [relation, subRules] of Object.entries(rules.relations)) {
        relations[relation] = isEmpty(subRules) ? true : buildSharedEntityRelations(subRules as IShareRule);
    }

    // Return the relations
    return relations;
}

/**
 * Whether a joined row belongs to the share's scope.
 *
 * Fails CLOSED: when the relation's target entity is known to have a `tenantId` column, a row that
 * does not present a matching value is dropped — including a row where the column was never
 * selected. "Cannot judge" must not mean "allow" on the @Public() token route: an unselected
 * `tenantId` used to make every joined row look in-scope.
 *
 * @param row - The joined row to judge.
 * @param scope - The share's tenant/organization.
 * @param metadata - Metadata of the row's entity, when it could be resolved.
 */
function isWithinScope(row: any, scope?: ISharedEntityScope, metadata?: EntityMetadata): boolean {
    if (!scope || !row || typeof row !== 'object') return true;

    const targetIsTenantScoped = metadata ? !!metadata.findColumnWithPropertyPath('tenantId') : 'tenantId' in row;
    if (targetIsTenantScoped && String(row.tenantId ?? '') !== String(scope.tenantId)) {
        return false;
    }

    if (scope.organizationId) {
        const targetIsOrgScoped = metadata
            ? !!metadata.findColumnWithPropertyPath('organizationId')
            : 'organizationId' in row;
        // An org-scoped row must match; a row whose organizationId is null is tenant-global and kept.
        if (targetIsOrgScoped && row.organizationId && String(row.organizationId) !== String(scope.organizationId)) {
            return false;
        }
    }

    return true;
}

/**
 * Filters the entity based on the share rules.
 *
 * @param entity - The entity to filter.
 * @param rules - The share rules for the shared entity.
 * @param scope - The share's tenant/organization; joined rows outside it are dropped.
 * @param metadata - Metadata of the entity the rules apply to; used to decide, per hop, whether a
 * joined row is REQUIRED to carry a matching `tenantId` (see {@link isWithinScope}).
 * @returns The filtered entity.
 */
export function filterSharedEntity(
    entity: any,
    rules: IShareRule,
    scope?: ISharedEntityScope,
    metadata?: EntityMetadata
): any {
    const result: any = {};

    for (const field of publishableFields(rules, metadata)) {
        const related = metadata?.findRelationWithPropertyPath(field)?.inverseEntityMetadata;
        if (!related) {
            result[field] = entity[field];
        } else if (!rules.relations?.[field]) {
            // A relation with rules of its own is answered by them alone, below
            result[field] = withoutHiddenColumns(entity[field], related);
        }
    }

    if (rules.relations) {
        for (const [relation, subRules] of Object.entries(rules.relations)) {
            if (!entity[relation]) continue;

            const target = metadata?.findRelationWithPropertyPath(relation)?.inverseEntityMetadata;

            if (Array.isArray(entity[relation])) {
                result[relation] = entity[relation]
                    .filter((item: any) => isWithinScope(item, scope, target))
                    .map((item: any) => filterSharedEntity(item, subRules as IShareRule, scope, target));
            } else if (isWithinScope(entity[relation], scope, target)) {
                result[relation] = filterSharedEntity(entity[relation], subRules as IShareRule, scope, target);
            }
        }
    }

    // Return the result
    return result;
}

/**
 * Generates a unique token for the shared entity.
 *
 * @returns A string of 32 characters.
 */
export function generateSharedEntityToken(): string {
    return randomBytes(16).toString('hex');
}
