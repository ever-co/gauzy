import { NotFoundException } from '@nestjs/common';
import { EntityManager, FindOptionsWhere, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ID } from '@gauzy/contracts';
import { MultiORMEnum, TenantAwareCrudService, TenantOrganizationBaseEntity } from '@gauzy/core';

/** A service whose reads and writes can take part in a transaction somebody else opened. */
export interface IJoinsTransaction {
	/** This service with its TypeORM statements, and the checks of the base around them, on the transaction. */
	joinedTo(manager: EntityManager): this;
}

/** Gives the view of a service whose reads and writes take part in the open transaction. */
export type JoinTransaction = <S extends IJoinsTransaction>(service: S) => S;

/** The base of the plugin's services: the platform's tenant and organization scope, and writes that belong together. */
export abstract class PerformanceCrudService<T extends TenantOrganizationBaseEntity> extends TenantAwareCrudService<T> {
	/**
	 * Runs reads and writes of one or more services in one transaction.
	 *
	 * @param work The work; it reaches each service, this one included, through the function it is given.
	 * @returns What the work answered. When it throws, nothing it wrote stays.
	 */
	async inTransaction<R>(work: (join: JoinTransaction) => Promise<R>): Promise<R> {
		if (this.ormType === MultiORMEnum.MikroORM) {
			// The repositories of MikroORM follow the open transaction on their own.
			return this.mikroOrmRepository.getEntityManager().transactional(() => work((service) => service));
		}
		return this.typeOrmRepository.manager.transaction((manager) => work((service) => service.joinedTo(manager)));
	}

	/**
	 * Writes a record only while it meets conditions. The statement checks them itself, so a change another request
	 * makes after this one read the record is not written over.
	 *
	 * @param id The record.
	 * @param conditions What the record has to be when it is written.
	 * @param changes The columns to write.
	 * @returns Whether the record was written.
	 */
	protected async updateWhile(
		id: ID,
		conditions: FindOptionsWhere<T>,
		changes: QueryDeepPartialEntity<T>
	): Promise<boolean> {
		try {
			const result = await this.update({ ...conditions, id } as FindOptionsWhere<T>, changes);
			return (result as UpdateResult).affected > 0;
		} catch (error) {
			// The base looks for the record on the same conditions first, and says so when there is none.
			if (error instanceof NotFoundException) {
				return false;
			}
			throw error;
		}
	}

	joinedTo(manager: EntityManager): this {
		const repository = manager.getRepository<T>(this.typeOrmRepository.target);
		return Object.create(this, { typeOrmRepository: { value: repository } });
	}
}
