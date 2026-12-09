import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { Manufacturer } from '../manufacturer.entity';

export class MikroOrmManufacturerRepository extends MikroOrmBaseEntityRepository<Manufacturer> {}
