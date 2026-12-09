import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { Brand } from '../brand.entity';

export class MikroOrmBrandRepository extends MikroOrmBaseEntityRepository<Brand> {}
