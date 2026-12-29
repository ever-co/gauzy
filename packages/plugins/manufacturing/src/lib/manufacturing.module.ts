import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MANUFACTURING_ENTITIES } from './manufacturing-entities';
import { MANUFACTURING_REPOSITORIES } from './manufacturing-repositories';

/**
 * The structures of manufacturing: operations, routings and bills of materials.
 *
 * It provides the repositories of its entities and no route yet. Every controller it declares carries
 * `ManufacturingGuarded`, so a tenant with the feature off is answered 404 on each of its routes.
 */
@Module({
	imports: [TypeOrmModule.forFeature(MANUFACTURING_ENTITIES), MikroOrmModule.forFeature(MANUFACTURING_ENTITIES)],
	providers: MANUFACTURING_REPOSITORIES
})
export class ManufacturingModule {}
