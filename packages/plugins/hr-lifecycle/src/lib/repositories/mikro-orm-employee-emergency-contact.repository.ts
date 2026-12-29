import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { EmployeeEmergencyContact } from '../entities/employee-emergency-contact.entity';

export class MikroOrmEmployeeEmergencyContactRepository extends MikroOrmBaseEntityRepository<EmployeeEmergencyContact> {}
