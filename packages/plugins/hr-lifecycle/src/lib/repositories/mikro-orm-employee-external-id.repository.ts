import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { EmployeeExternalId } from '../entities/employee-external-id.entity';

export class MikroOrmEmployeeExternalIdRepository extends MikroOrmBaseEntityRepository<EmployeeExternalId> {}
