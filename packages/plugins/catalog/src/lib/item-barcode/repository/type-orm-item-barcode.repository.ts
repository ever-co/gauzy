import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ItemBarcode } from '../item-barcode.entity';

@Injectable()
export class TypeOrmItemBarcodeRepository extends Repository<ItemBarcode> {
	constructor(@InjectRepository(ItemBarcode) readonly repository: Repository<ItemBarcode>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
