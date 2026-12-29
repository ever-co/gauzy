import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { AccountingProfile } from '../accounting-profile.entity';

export class MikroOrmAccountingProfileRepository extends MikroOrmBaseEntityRepository<AccountingProfile> {}
