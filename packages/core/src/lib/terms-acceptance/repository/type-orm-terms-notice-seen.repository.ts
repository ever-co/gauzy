import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TermsNoticeSeen } from '../terms-notice-seen.entity';

@Injectable()
export class TypeOrmTermsNoticeSeenRepository extends Repository<TermsNoticeSeen> {
	constructor(@InjectRepository(TermsNoticeSeen) readonly repository: Repository<TermsNoticeSeen>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
