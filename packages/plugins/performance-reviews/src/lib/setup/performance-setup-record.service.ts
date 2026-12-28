import { ConflictException } from '@nestjs/common';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import {
	ID,
	IPagination,
	IPerformanceScope,
	IPerformanceSetupRemoval,
	IPerformanceSetupUse,
	PerformanceErrorCode,
	PerformanceSetupRemovalEnum
} from '@gauzy/contracts';
import { TenantOrganizationBaseEntity } from '@gauzy/core';
import { PerformanceCrudService } from '../performance-crud.service';

/** A record of the performance setup: a focus area, a criterion or a scale. */
export type PerformanceSetupRecord = TenantOrganizationBaseEntity & { name: string };

/**
 * What focus areas, criteria and scales have in common: they are listed by name, a name is used once in an
 * organization, and a record that is in use is deactivated instead of deleted.
 */
export abstract class PerformanceSetupRecordService<
	T extends PerformanceSetupRecord
> extends PerformanceCrudService<T> {
	/**
	 * Counts what uses a record.
	 *
	 * @param id The record.
	 * @param scope Its organization.
	 * @returns One entry per kind of record that uses it; none when nothing does.
	 */
	protected abstract usesOf(id: ID, scope: IPerformanceScope): Promise<IPerformanceSetupUse[]>;

	/**
	 * Lists the records of an organization by name.
	 *
	 * @param scope The organization.
	 * @param isActive Only the active or only the inactive ones; both when left out.
	 */
	async list(scope: IPerformanceScope, isActive?: boolean): Promise<IPagination<T>> {
		const { organizationId } = scope;
		const where = isActive === undefined ? { organizationId } : { organizationId, isActive };
		return this.findAll({ where, order: { name: 'ASC' } } as never);
	}

	/** @throws NotFoundException when the organization has no such record. */
	async get(id: ID, scope: IPerformanceScope): Promise<T> {
		return this.findOneByWhereOptions({ id, organizationId: scope.organizationId } as never);
	}

	/**
	 * Deletes a record nothing uses, and deactivates one that is in use: what uses it keeps it, and it is no longer
	 * offered.
	 *
	 * @param id The record.
	 * @param scope Its organization.
	 * @returns What became of it, and what uses it.
	 * @throws NotFoundException when the organization has no such record.
	 */
	async remove(id: ID, scope: IPerformanceScope): Promise<IPerformanceSetupRemoval> {
		await this.get(id, scope);
		const usedBy = await this.usesOf(id, scope);
		if (usedBy.length > 0) {
			await this.deactivate(id);
			return { id, outcome: PerformanceSetupRemovalEnum.DEACTIVATED, usedBy };
		}
		await this.withdraw(id);
		return { id, outcome: PerformanceSetupRemovalEnum.DELETED, usedBy };
	}

	/** Stops offering a record that is in use. */
	protected async deactivate(id: ID): Promise<void> {
		await this.update(id, { isActive: false } as unknown as QueryDeepPartialEntity<T>);
	}

	/** Deletes a record nothing uses. */
	protected async withdraw(id: ID): Promise<void> {
		await this.softDelete(id);
	}

	/**
	 * Runs a write that gives a record its name, unless another record of the organization has it.
	 *
	 * @param name The name; undefined when the write leaves it as it is.
	 * @param scope The organization.
	 * @param write The write.
	 * @param id The record that is written, when it exists already.
	 * @returns What the write answered.
	 * @throws ConflictException when another live record has the name, in whatever case.
	 */
	protected async writeNamed<R>(
		name: string | undefined,
		scope: IPerformanceScope,
		write: () => Promise<R>,
		id?: ID
	): Promise<R> {
		if (name === undefined) {
			return write();
		}
		await this.assertNameFree(name, scope, id);
		try {
			return await write();
		} catch (error) {
			// Two requests with one name both pass the check, and the unique index refuses the second: say so.
			await this.assertNameFree(name, scope, id);
			throw error;
		}
	}

	private async assertNameFree(name: string, scope: IPerformanceScope, id?: ID): Promise<void> {
		const { items } = await this.list(scope);
		const wanted = name.toLocaleLowerCase();
		const isTaken = items.some((record) => record.id !== id && record.name.toLocaleLowerCase() === wanted);
		if (isTaken) {
			throw new ConflictException({
				message: `"${name}" already exists in this organization`,
				code: PerformanceErrorCode.NAME_TAKEN
			});
		}
	}
}

/** The members a change states. One that is undefined keeps what the record has, as one left out does. */
export function statedIn<I extends object>(change: I): Partial<I> {
	const stated = Object.entries(change).filter(([, value]) => value !== undefined);
	return Object.fromEntries(stated) as Partial<I>;
}

/** The entries of a usage count that name a use. */
export function usesFound(uses: readonly IPerformanceSetupUse[]): IPerformanceSetupUse[] {
	return uses.filter((use) => use.count > 0);
}
