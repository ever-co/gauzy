import { Injectable, Optional } from '@nestjs/common';
import { MikroORM } from '@mikro-orm/core';
import { isUUID } from 'class-validator';
import { And, DataSource, FindOperator, In } from 'typeorm';
import { ID } from '@gauzy/contracts';
import { chunks } from '@gauzy/utils';
import type { FilterNode } from '../api/query-ast';
import { toMikroOrmWhere, toWhereClause } from '../api/query-translator';
import { RequestContext } from '../core/context';
import { readMikroOrmScopeColumn, resolveMikroOrmScopeColumn } from '../core/crud/mikro-orm-scope-column.helper';
import { currentOrganizationBoundary } from '../core/crud/organization-boundary';
import { getORMType, MultiORMEnum } from '../core/utils';
import type { IRecordReader } from './record-access';
import { RecordTypeRegistry } from './record-type.registry';

/** What a record of any type is known by: its id, spelled as it is stored, and the organization it is in. */
export interface IStoredRecord {
	readonly id: ID;
	readonly organizationId: ID | null;
}

/** How many ids one statement names: every database takes a limited number of parameters. */
const IDS_PER_READ = 500;

/** The conditions of a TypeORM read: one set, or a list of alternatives. */
type ReadConditions = Record<string, unknown>;

/**
 * The conditions of a filter, narrowed to the records named.
 *
 * The ids are added here and not to the filter: for TypeORM the translation keeps the last of two conditions on one
 * field, so the ids asked for would replace those a read scope names, and every record asked for would be answered.
 *
 * @param within The translated filter.
 * @param ids The records.
 */
function namedAmong(
	within: ReadConditions | ReadConditions[] | undefined,
	ids: readonly ID[]
): ReadConditions | ReadConditions[] {
	if (Array.isArray(within)) {
		return within.map((alternative) => namedAmong(alternative, ids) as ReadConditions);
	}
	const stated = within?.['id'] as FindOperator<ID> | undefined;
	return { ...within, id: stated ? And(stated, In(ids)) : In(ids) };
}

/**
 * The signed-in user as a list source's read scope takes them.
 *
 * @returns The reader, or `null` when nobody is signed in.
 */
export function currentRecordReader(): IRecordReader | null {
	const tenantId = RequestContext.currentTenantId();
	if (!tenantId) {
		return null;
	}
	return {
		tenantId,
		organizationBoundary: currentOrganizationBoundary(),
		permissions: RequestContext.currentPermissions()
	};
}

/**
 * Finds records of any type by their ids, for the features that keep references to records of many types (links,
 * timelines, notifications) and have to leave out those a person may not see.
 */
@Injectable()
export class RecordReaderService {
	constructor(
		private readonly registry: RecordTypeRegistry,
		@Optional() private readonly dataSource?: DataSource,
		@Optional() private readonly orm?: MikroORM
	) {}

	/**
	 * Whether a record type states who may read its records. Without that statement (its list source) no record of the
	 * type is answered to anybody.
	 *
	 * @param recordType The record type key.
	 */
	statesReaders(recordType: string): boolean {
		return Boolean(this.registry.listSource(recordType));
	}

	/**
	 * The records the signed-in user may read, out of the ones named: those the read scope of the type's list source
	 * lets through. A deleted record is not among them.
	 *
	 * @param recordType The record type key.
	 * @param ids The records.
	 * @returns The readable ones, in no particular order; none when nobody is signed in.
	 */
	async readable(recordType: string, ids: readonly ID[]): Promise<IStoredRecord[]> {
		const reader = currentRecordReader();
		const source = this.registry.listSource(recordType);
		if (!reader || !source) {
			return [];
		}
		const scope = await source.readScope(reader);
		return scope.reads === 'WHERE' ? await this.find(recordType, ids, scope.filter) : [];
	}

	/**
	 * The records of a tenant out of the ones named, whoever may read them. For the platform's own work: what it
	 * answers must not reach a person who may not read the records.
	 *
	 * @param recordType The record type key.
	 * @param ids The records.
	 * @param tenantId The tenant.
	 * @returns The ones that exist and are not deleted, in no particular order.
	 */
	async existing(recordType: string, ids: readonly ID[], tenantId: ID): Promise<IStoredRecord[]> {
		return await this.find(recordType, ids, { kind: 'condition', path: ['tenantId'], op: 'eq', value: tenantId });
	}

	/** The named records inside a filter. A value that is no id names no record. */
	private async find(recordType: string, ids: readonly ID[], within: FilterNode): Promise<IStoredRecord[]> {
		const entity = this.registry.get(recordType)?.entity;
		if (!entity) {
			return [];
		}
		const named = [...new Set(ids)].filter((id) => isUUID(id));
		const records: IStoredRecord[] = [];
		for (const some of chunks(named, IDS_PER_READ)) {
			records.push(...(await this.read(entity, within, some)));
		}
		return records;
	}

	private async read(entity: string, within: FilterNode, ids: readonly ID[]): Promise<IStoredRecord[]> {
		return getORMType() === MultiORMEnum.MikroORM
			? await this.readWithMikroOrm(entity, within, ids)
			: await this.readWithTypeOrm(entity, within, ids);
	}

	private async readWithTypeOrm(entity: string, within: FilterNode, ids: readonly ID[]): Promise<IStoredRecord[]> {
		if (!this.dataSource?.hasMetadata(entity)) {
			return [];
		}
		const repository = this.dataSource.getRepository<IStoredRecord>(entity);
		const hasOrganization = repository.metadata.hasColumnWithPropertyPath('organizationId');
		const rows = await repository.find({
			select: { id: true, ...(hasOrganization ? { organizationId: true } : {}) },
			where: namedAmong(toWhereClause(within), ids),
			loadEagerRelations: false
		});
		return rows.map(({ id, organizationId }) => ({ id, organizationId: organizationId ?? null }));
	}

	private async readWithMikroOrm(entity: string, within: FilterNode, ids: readonly ID[]): Promise<IStoredRecord[]> {
		const metadata = this.orm?.getMetadata().find(entity);
		if (!metadata) {
			return [];
		}
		const organization = resolveMikroOrmScopeColumn(metadata, 'organizationId');
		// This translation keeps the tree of a filter, so the ids stand beside whatever the filter states on them.
		const filter: FilterNode = {
			kind: 'and',
			children: [within, { kind: 'condition', path: ['id'], op: 'in', value: ids }]
		};
		const rows: Array<{ id: ID }> = await this.orm.em.find(metadata.className, toMikroOrmWhere(filter), {
			fields: ['id', ...(organization ? [organization.hydratedBy] : [])],
			// The rows are partial: they must neither come from the identity map nor stay in it.
			disableIdentityMap: true
		} as never);
		return rows.map((row) => ({
			id: row.id,
			organizationId: organization ? ((readMikroOrmScopeColumn(row, organization) as ID) ?? null) : null
		}));
	}
}
