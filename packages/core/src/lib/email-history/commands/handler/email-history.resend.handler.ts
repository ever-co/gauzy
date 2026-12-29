import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { UpdateResult } from 'typeorm';
import { IEmailHistory } from '@gauzy/contracts';
import { EmailService } from '../../../email-send/email.service';
import { EmailHistoryService } from '../../email-history.service';
import { EmailHistoryResendCommand } from '../email-history.resend.command';

@CommandHandler(EmailHistoryResendCommand)
export class EmailHistoryResendHandler implements ICommandHandler<EmailHistoryResendCommand> {
	constructor(
		private readonly emailService: EmailService,
		private readonly emailHistoryService: EmailHistoryService
	) {}

	/**
	 * Executes the EmailHistoryResendCommand to resend an email.
	 *
	 * @param command - The command containing email input and language code.
	 * @returns A promise that resolves with either an UpdateResult or an updated IEmailHistory.
	 */
	public async execute(command: EmailHistoryResendCommand): Promise<UpdateResult | IEmailHistory> {
		const { id, input, languageCode } = command;
		const resent = await this.emailService.resendEmail(id, input, languageCode);
		const [email] = await this.emailHistoryService.withinCallerView([resent]);
		return email;
	}
}
