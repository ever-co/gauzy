import { ICommand } from '@nestjs/cqrs';
import { IAppIntegrationConfig } from '@gauzy/common';
import { ISigninCodeRequestInput, LanguagesEnum } from '@gauzy/contracts';

export class WorkspaceSigninSendCodeCommand implements ICommand {
	static readonly type = '[Password Less] Send Workspace Signin Authentication Code';

	constructor(
		public readonly input: ISigninCodeRequestInput & Partial<IAppIntegrationConfig>,
		public readonly locale: LanguagesEnum
	) {}
}
