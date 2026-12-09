import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { BusinessDocument } from '../entities/business-document.entity';

export class MikroOrmBusinessDocumentRepository extends MikroOrmBaseEntityRepository<BusinessDocument> {}
