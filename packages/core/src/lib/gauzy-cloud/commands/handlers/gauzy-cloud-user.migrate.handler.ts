import { BadRequestException } from '@nestjs/common';
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { switchMap, catchError } from 'rxjs/operators';
import { GauzyCloudService } from '../../gauzy-cloud.service';
import { GauzyCloudUserMigrateCommand } from './../gauzy-cloud-user.migrate.command';

@CommandHandler(GauzyCloudUserMigrateCommand)
export class GauzyCloudUserMigrateHandler implements ICommandHandler<GauzyCloudUserMigrateCommand> {

	constructor(
		private readonly gauzyCloudService: GauzyCloudService
	) {}

	public async execute(command: GauzyCloudUserMigrateCommand): Promise<any> {
		const { input } = command;
		return this.gauzyCloudService.migrateUser(input).pipe(
			switchMap((response: any) => {
				if (response && response.data) {
					const { data } = response;
					const { password } = input;
					return this.gauzyCloudService.extractToken({
						email: data.email,
						password
					});
				}
			}),
			catchError((error) => {
				// Never the error itself: its request config holds the password or the token that was sent.
				console.log('Bad Promise:', error?.response?.status, error?.message);
				throw new BadRequestException(error);
			})
		);
	}
}
