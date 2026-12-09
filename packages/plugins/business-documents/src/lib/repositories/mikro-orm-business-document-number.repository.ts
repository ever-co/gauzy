import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { BusinessDocumentNumber } from '../entities/business-document-number.entity';

export class MikroOrmBusinessDocumentNumberRepository extends MikroOrmBaseEntityRepository<BusinessDocumentNumber> {}
