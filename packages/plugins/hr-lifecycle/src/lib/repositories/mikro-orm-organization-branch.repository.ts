import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { OrganizationBranch } from '../entities/organization-branch.entity';

export class MikroOrmOrganizationBranchRepository extends MikroOrmBaseEntityRepository<OrganizationBranch> {}
