import { EntityManager as MikroOrmEntityManager } from '@mikro-orm/core';
import { EntityManager as TypeOrmEntityManager } from 'typeorm';

/**
 * The entity manager of the caller's transaction, of the ORM the installation runs. Every write of the engine takes
 * one, so an entry, its history and the owner's document are saved together or not at all.
 */
export type DocumentManager = TypeOrmEntityManager | MikroOrmEntityManager;

/**
 * Whether a manager is MikroORM's, by its class or, when it comes from a second copy of the package, by two methods
 * TypeORM's does not have. It is the test the platform's event outbox makes.
 */
export function isMikroOrmManager(manager: DocumentManager): manager is MikroOrmEntityManager {
	if (manager instanceof MikroOrmEntityManager) {
		return true;
	}
	const candidate = manager as { getUnitOfWork?: unknown; nativeUpdate?: unknown };
	return typeof candidate.getUnitOfWork === 'function' && typeof candidate.nativeUpdate === 'function';
}
