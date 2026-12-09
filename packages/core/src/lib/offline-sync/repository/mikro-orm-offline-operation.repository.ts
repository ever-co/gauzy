import { MikroOrmBaseEntityRepository } from '../../core/repository/mikro-orm-base-entity.repository';
import { OfflineOperation } from '../offline-operation.entity';

export class MikroOrmOfflineOperationRepository extends MikroOrmBaseEntityRepository<OfflineOperation> {}
