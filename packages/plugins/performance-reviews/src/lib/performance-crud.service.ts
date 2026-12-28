import { EntityManager } from 'typeorm';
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

	joinedTo(manager: EntityManager): this {
		const repository = manager.getRepository<T>(this.typeOrmRepository.target);
		return Object.create(this, { typeOrmRepository: { value: repository } });
	}
}
