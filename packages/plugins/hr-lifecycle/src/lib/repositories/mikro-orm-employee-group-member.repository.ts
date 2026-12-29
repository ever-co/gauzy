import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { EmployeeGroupMember } from '../entities/employee-group-member.entity';

export class MikroOrmEmployeeGroupMemberRepository extends MikroOrmBaseEntityRepository<EmployeeGroupMember> {}
