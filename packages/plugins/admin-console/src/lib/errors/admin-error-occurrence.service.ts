import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { ID } from '@gauzy/contracts';
import { CrudService, MultiORMEnum } from '@gauzy/core';
import { AdminErrorOccurrence } from './admin-error-occurrence.entity';
import { IAdminErrorOccurrenceColumns } from './admin-errors.types';
import { MikroOrmAdminErrorOccurrenceRepository } from './repository/mikro-orm-admin-error-occurrence.repository';
import { TypeOrmAdminErrorOccurrenceRepository } from './repository/type-orm-admin-error-occurrence.repository';

/** An occurrence as it is written: its columns, its group, and the id its source gives it. */
export type IAdminErrorOccurrenceRow = IAdminErrorOccurrenceColumns & { readonly id: ID; readonly groupId: ID };

/**
 * The error occurrences. Each names the tenant, organization and user it happened for, so the tenant's own view reads
 * its tenant's occurrences only.
 */
@Injectable()
export class AdminErrorOccurrenceService extends CrudService<AdminErrorOccurrence> {
	constructor(
		readonly typeOrmAdminErrorOccurrenceRepository: TypeOrmAdminErrorOccurrenceRepository,
		readonly mikroOrmAdminErrorOccurrenceRepository: MikroOrmAdminErrorOccurrenceRepository
	) {
		super(typeOrmAdminErrorOccurrenceRepository, mikroOrmAdminErrorOccurrenceRepository);
	}

	/** Those of the ids an occurrence is stored under. */
	async storedIds(ids: ID[]): Promise<Set<ID>> {
		if (ids.length === 0) {
			return new Set();
		}
		const stored = await this.find({ where: { id: In(ids) } });
		return new Set(stored.map((occurrence) => occurrence.id));
	}

	/** Whether the tenant has an occurrence of the group already. */
	async tenantHasOccurrence(groupId: ID, tenantId: ID): Promise<boolean> {
		const found = await this.find({ where: { groupId, tenantId }, take: 1 });
		return found.length > 0;
	}

	/** How many tenants have an occurrence of the group. TypeORM is initialised under both ORMs, so this reads through it. */
	async countTenants(groupId: ID): Promise<number> {
		const row = await this.typeOrmAdminErrorOccurrenceRepository
			.createQueryBuilder('occurrence')
			.select('COUNT(DISTINCT occurrence.tenantId)', 'tenants')
			.where('occurrence.groupId = :groupId', { groupId })
			.getRawOne<{ tenants: number | string }>();
		return Number(row?.tenants ?? 0);
	}

	/**
	 * Inserts the occurrence under its own id unless one is stored under it, so that two processes writing the same
	 * failure count it once: the second insert is refused by the key, and its caller is told it wrote nothing.
	 *
	 * @returns Whether this call inserted it.
	 */
	async insertOnce(row: IAdminErrorOccurrenceRow): Promise<boolean> {
		try {
			await this.insertRow(row);
			return true;
		} catch (error) {
			const stored = await this.storedIds([row.id]);
			if (stored.has(row.id)) {
				return false;
			}
			throw error;
		}
	}

	/** Under TypeORM `create` and `createMany` save, which updates a row stored under the same id: a plain insert. */
	private async insertRow(row: IAdminErrorOccurrenceRow): Promise<void> {
		if (this.ormType === MultiORMEnum.MikroORM) {
			await this.createMany([row]);
			return;
		}
		await this.typeOrmAdminErrorOccurrenceRepository.insert(row);
	}
}
