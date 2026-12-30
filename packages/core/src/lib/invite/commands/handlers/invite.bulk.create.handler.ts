import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { ICreateEmailInvitesOutput } from '@gauzy/contracts';
import { isEmpty } from '@gauzy/utils';
import { InviteService } from './../../invite.service';
import { asksForPerAddressResults, InviteBatchService } from './../../invite-batch.service';
import { InviteBulkCreateCommand } from './../invite.bulk.create.command';

@CommandHandler(InviteBulkCreateCommand)
export class InviteBulkCreateHandler implements ICommandHandler<InviteBulkCreateCommand> {
	constructor(
		private readonly inviteService: InviteService,
		private readonly inviteBatchService: InviteBatchService
	) {}

	/**
	 * Executes the bulk invite creation command.
	 *
	 * @param command - The InviteBulkCreateCommand containing the input data and language code, and the member
	 * without an account a claim hands over.
	 * @returns A promise that resolves with the result of the bulk invite creation.
	 */
	public async execute(command: InviteBulkCreateCommand): Promise<ICreateEmailInvitesOutput> {
		const { input, languageCode, placeholderEmployeeId } = command;
		const isClaim = !isEmpty(placeholderEmployeeId);
		if (!isClaim && asksForPerAddressResults(input)) {
			return await this.inviteBatchService.send(input, languageCode);
		}
		return await this.inviteService.createBulk(input, languageCode, placeholderEmployeeId);
	}
}
