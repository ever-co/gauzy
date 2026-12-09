import { MikroOrmBaseEntityRepository } from '../../core/repository/mikro-orm-base-entity.repository';
import { OfflineException } from '../offline-exception.entity';

export class MikroOrmOfflineExceptionRepository extends MikroOrmBaseEntityRepository<OfflineException> {}
