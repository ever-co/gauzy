import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { EntityMetadata } from 'typeorm';
import { IShareRule } from '@gauzy/contracts';
import {
	assertShareRulesAreSafe,
	buildSharedEntitySelect,
	filterSharedEntity,
	SHARED_ENTITY_MAX_RELATION_DEPTH
} from './shared-entity.helper';

/**
 * Regression suite for the SharedEntity cross-tenant pivot (GHSA-cx2q-xmh2-pc38 / GHSA-gpg5-qwjc-8hqh
 * residuals).
 *
 * The token route is `@Public()`: there is no request-context tenant, so every isolation decision is
 * made from the SHARE's own stored scope. Three ways the first round of fixes still leaked:
 *
 * - a `null` sub-rule (`{ relations: { employees: null } }`) was treated as a harmless leaf, and
 *   `buildSharedEntityRelations` turns it into `relation: true` — the whole related row, its eager
 *   relations included, with no field allow-list and no further validation of what that hop reaches;
 * - an unresolved relation left `tenantId` out of the nested select, and the scope filter only
 *   compared when `row.tenantId` was truthy — so a row it could not judge was KEPT (fail open);
 * - and the depth bound has to hold for the nested rules too, not just the root.
 */

/** Minimal EntityMetadata stand-in: only the two lookups the helper actually uses. */
interface IFakeEntity {
	name: string;
	columns: string[];
	relations?: Record<string, string>;
}

function metadataFor(name: string, graph: Record<string, IFakeEntity>): EntityMetadata {
	const entity = graph[name];
	return {
		name: entity.name,
		findColumnWithPropertyPath: (path: string) => (entity.columns.includes(path) ? ({ propertyPath: path } as any) : undefined),
		findRelationWithPropertyPath: (path: string) => {
			const target = entity.relations?.[path];
			if (!target) return undefined;
			return { propertyPath: path, inverseEntityMetadata: metadataFor(target, graph) } as any;
		}
	} as unknown as EntityMetadata;
}

const GRAPH: Record<string, IFakeEntity> = {
	Organization: {
		name: 'Organization',
		columns: ['id', 'name', 'tenantId', 'organizationId'],
		relations: { employees: 'Employee', featureOrganizations: 'FeatureOrganization' }
	},
	Employee: {
		name: 'Employee',
		columns: ['id', 'billRateValue', 'tenantId', 'organizationId'],
		relations: { user: 'User' }
	},
	// Every hop below is tenant-scoped and RESOLVABLE, so a depth test using them can only fail on
	// the depth bound — not on the unknown-relation check that runs first.
	User: { name: 'User', columns: ['id', 'email', 'tenantId'], relations: { role: 'Role' } },
	Role: { name: 'Role', columns: ['id', 'name', 'tenantId'] },
	// Tenant-scoped itself (the real FeatureOrganization extends TenantOrganizationBaseEntity) — the
	// pivot in the advisory is the SECOND hop, into the global entity behind it.
	FeatureOrganization: {
		name: 'FeatureOrganization',
		columns: ['id', 'featureId', 'tenantId', 'organizationId'],
		relations: { feature: 'Feature' }
	},
	// A GLOBAL (tenant-less) entity — Feature/Tenant/Language/Report/Currency are the real ones, and
	// where `Organization.featureOrganizations -> feature -> featureOrganizations -> tenant -> ...`
	// escaped the tenant.
	Feature: { name: 'Feature', columns: ['id', 'code', 'name'] }
};

const ORGANIZATION = () => metadataFor('Organization', GRAPH);

describe('assertShareRulesAreSafe', () => {
	it('accepts a plain, tenant-scoped share', () => {
		const rules: IShareRule = { fields: ['name'], relations: { employees: { fields: ['billRateValue'] } } };
		expect(() => assertShareRulesAreSafe(ORGANIZATION(), rules)).not.toThrow();
	});

	it('accepts rules with no relations at all', () => {
		expect(() => assertShareRulesAreSafe(ORGANIZATION(), { fields: ['name'] } as IShareRule)).not.toThrow();
		expect(() => assertShareRulesAreSafe(ORGANIZATION(), { fields: [], relations: {} } as IShareRule)).not.toThrow();
	});

	it('allows a first hop that is itself tenant-scoped', () => {
		const rules = { fields: ['name'], relations: { featureOrganizations: { fields: ['featureId'] } } } as IShareRule;
		expect(() => assertShareRulesAreSafe(ORGANIZATION(), rules)).not.toThrow();
	});

	it('refuses the SECOND hop into a tenant-less entity (the original pivot)', () => {
		// Organization -> featureOrganizations (tenant-scoped, fine) -> feature (GLOBAL, the escape).
		const rules = {
			fields: ['name'],
			relations: { featureOrganizations: { fields: ['featureId'], relations: { feature: { fields: ['code'] } } } }
		} as unknown as IShareRule;
		expect(() => assertShareRulesAreSafe(ORGANIZATION(), rules)).toThrow(ForbiddenException);
	});

	it('refuses an unknown relation', () => {
		const rules = { fields: [], relations: { nope: { fields: [] } } } as unknown as IShareRule;
		expect(() => assertShareRulesAreSafe(ORGANIZATION(), rules)).toThrow(BadRequestException);
	});

	it.each([[null], [undefined], ['employees'], [[]]])(
		'refuses a %p sub-rule instead of treating it as a leaf',
		(subRules) => {
			const rules = { fields: [], relations: { employees: subRules } } as unknown as IShareRule;
			expect(() => assertShareRulesAreSafe(ORGANIZATION(), rules)).toThrow(BadRequestException);
		}
	);

	it(`bounds the nesting at ${SHARED_ENTITY_MAX_RELATION_DEPTH} hops`, () => {
		// Organization -> employees -> user -> role. Every hop EXISTS and is tenant-scoped, so the
		// only thing that can reject this is the depth bound itself. (An earlier version of this test
		// used a made-up relation name, which tripped the unknown-relation check first — the depth
		// guard could have been deleted entirely and the test would still have passed.)
		const deep = {
			fields: [],
			relations: {
				employees: { fields: [], relations: { user: { fields: [], relations: { role: { fields: [] } } } } }
			}
		} as unknown as IShareRule;

		expect(() => assertShareRulesAreSafe(ORGANIZATION(), deep)).toThrow(
			/may not be nested deeper than 2 levels/
		);
	});

	it('allows nesting exactly AT the bound', () => {
		const atLimit = {
			fields: [],
			relations: { employees: { fields: [], relations: { user: { fields: ['email'] } } } }
		} as unknown as IShareRule;
		expect(() => assertShareRulesAreSafe(ORGANIZATION(), atLimit)).not.toThrow();
	});

	it('refuses a non-object / array relations map', () => {
		expect(() =>
			assertShareRulesAreSafe(ORGANIZATION(), { fields: [], relations: 'employees' } as unknown as IShareRule)
		).toThrow(BadRequestException);
		expect(() =>
			assertShareRulesAreSafe(ORGANIZATION(), { fields: [], relations: ['employees'] } as unknown as IShareRule)
		).toThrow(BadRequestException);
	});
});

describe('buildSharedEntitySelect', () => {
	it('always selects the scope columns so joined rows can be judged afterwards', () => {
		const select = buildSharedEntitySelect({ fields: ['name'] } as IShareRule, ORGANIZATION());
		expect(select).toMatchObject({ id: true, name: true, tenantId: true, organizationId: true });
	});

	it('never selects a forbidden column even when the rules name it', () => {
		const select = buildSharedEntitySelect({ fields: ['name', 'hash', 'refreshToken'] } as IShareRule, ORGANIZATION());
		expect(select).not.toHaveProperty('hash');
		expect(select).not.toHaveProperty('refreshToken');
	});

	it('fails CLOSED when a relation cannot be resolved against the metadata', () => {
		// An unresolved hop means no `tenantId` in the nested select — and a row without `tenantId`
		// cannot be scope-checked. Building the query at all would return rows that cannot be judged.
		const rules = { fields: [], relations: { ghost: { fields: [] } } } as unknown as IShareRule;
		expect(() => buildSharedEntitySelect(rules, ORGANIZATION())).toThrow(BadRequestException);
	});
});

describe('filterSharedEntity', () => {
	const SCOPE = { tenantId: 'tenant-A', organizationId: 'org-1' };
	const RULES = { fields: ['name'], relations: { employees: { fields: ['billRateValue'] } } } as IShareRule;

	const entity = () => ({
		id: 'org-1',
		name: 'Acme',
		tenantId: 'tenant-A',
		employees: [
			{ id: 'e1', billRateValue: 10, tenantId: 'tenant-A', organizationId: 'org-1' },
			{ id: 'e2', billRateValue: 20, tenantId: 'tenant-B', organizationId: 'org-9' }, // another tenant
			{ id: 'e3', billRateValue: 30 } // scope columns MISSING — cannot be judged
		]
	});

	it('drops joined rows belonging to another tenant', () => {
		const result = filterSharedEntity(entity(), RULES, SCOPE, ORGANIZATION());
		expect(result.employees).toEqual([{ billRateValue: 10 }]);
	});

	it('drops a joined row whose tenantId was never selected — fail closed', () => {
		const result = filterSharedEntity(entity(), RULES, SCOPE, ORGANIZATION());
		expect(result.employees).toHaveLength(1);
		expect(result.employees).not.toContainEqual({ billRateValue: 30 });
	});

	it('CONTROL: without the metadata the row that cannot be judged is kept — the pre-fix fail-open', () => {
		// Same data, same scope, no metadata: `'tenantId' in row` is false for e3, so it survives.
		const result = filterSharedEntity(entity(), RULES, SCOPE);
		expect(result.employees).toEqual([{ billRateValue: 10 }, { billRateValue: 30 }]);
	});

	it('never emits a forbidden field even if the stored rules name it', () => {
		const rules = { fields: ['name', 'hash'] } as IShareRule;
		const result = filterSharedEntity({ name: 'Acme', hash: 'secret' }, rules, SCOPE, ORGANIZATION());
		expect(result).toEqual({ name: 'Acme' });
		expect(result).not.toHaveProperty('hash');
	});

	it('leaves a relation that has rules of its own to those rules, also when a field names it', () => {
		const rules = { ...RULES, fields: ['name', 'employees'] } as IShareRule;
		const result = filterSharedEntity(entity(), rules, SCOPE, ORGANIZATION());
		expect(result.employees).toEqual([{ billRateValue: 10 }]);

		const single = { ...entity(), employees: { id: 'e2', tenantId: 'tenant-B' } };
		expect(filterSharedEntity(single, rules, SCOPE, ORGANIZATION())).toEqual({ name: 'Acme' });
	});
});
