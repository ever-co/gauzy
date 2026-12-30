import { Injectable } from '@nestjs/common';
import { ICandidateTechnologies, ICandidateTechnologiesCreateInput } from '@gauzy/contracts';
import { CandidateInterviewCriteriaService } from './../candidate-interview/candidate-interview-criteria.service';
import { CandidateTechnologies } from './candidate-technologies.entity';
import { TypeOrmCandidateTechnologiesRepository } from './repository/type-orm-candidate-technologies.repository';
import { MikroOrmCandidateTechnologiesRepository } from './repository/mikro-orm-candidate-technologies.repository';

@Injectable()
export class CandidateTechnologiesService extends CandidateInterviewCriteriaService<CandidateTechnologies> {
	constructor(
		typeOrmCandidateTechnologiesRepository: TypeOrmCandidateTechnologiesRepository,
		mikroOrmCandidateTechnologiesRepository: MikroOrmCandidateTechnologiesRepository
	) {
		super(typeOrmCandidateTechnologiesRepository, mikroOrmCandidateTechnologiesRepository);
	}

	/**
	 *
	 * @param createInput
	 * @returns
	 */
	async createBulk(createInput: ICandidateTechnologiesCreateInput[]) {
		return await this.saveMany(createInput);
	}

	/**
	 *
	 * @param interviewId
	 * @returns
	 */
	async getTechnologiesByInterviewId(interviewId: string): Promise<ICandidateTechnologies[]> {
		return await this.findInterviewCriteria(interviewId);
	}
}
