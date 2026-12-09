import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { BusinessDocumentLine } from '../entities/business-document-line.entity';

export class MikroOrmBusinessDocumentLineRepository extends MikroOrmBaseEntityRepository<BusinessDocumentLine> {}
