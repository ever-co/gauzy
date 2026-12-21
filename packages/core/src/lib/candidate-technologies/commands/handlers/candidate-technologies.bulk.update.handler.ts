import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { CandidateTechnologiesService } from '../../candidate-technologies.service';
import { CandidateTechnologiesBulkUpdateCommand } from '../candidate-technologies.bulk.update.command';

@CommandHandler(CandidateTechnologiesBulkUpdateCommand)
export class CandidateTechnologiesBulkUpdateHandler
	implements ICommandHandler<CandidateTechnologiesBulkUpdateCommand> {
	constructor(
		private readonly candidateTechnologiesService: CandidateTechnologiesService
	) {}

	public async execute(
		command: CandidateTechnologiesBulkUpdateCommand
	): Promise<any> {
		const { technologies } = command;
		// Every row is written before the answer, so a row the caller may not change (a candidate's reach is their own
		// interviews) is refused to the caller instead of failing after the request has been answered.
		await Promise.all(
			technologies.map((item) => this.candidateTechnologiesService.update(item.id, { ...item }))
		);
		return;
	}
}
