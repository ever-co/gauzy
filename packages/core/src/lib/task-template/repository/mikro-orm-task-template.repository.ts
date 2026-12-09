import { MikroOrmBaseEntityRepository } from '../../core/repository/mikro-orm-base-entity.repository';
import { TaskTemplate } from '../task-template.entity';

export class MikroOrmTaskTemplateRepository extends MikroOrmBaseEntityRepository<TaskTemplate> {}
