import { Global, Module } from '@nestjs/common';
import { USER_SIGN_IN_FACTS } from '@gauzy/contracts';
import { EmployeeModule, FeatureModule, InviteModule, UserModule } from '@gauzy/core';
import { AdminUserFactsReader } from './admin-user-facts.reader';
import { AdminUserFactsService } from './admin-user-facts.service';

/**
 * The console's part of the existing users page: the sign-in facts the core user list routes add when asked.
 *
 * Global, so the core controllers of those routes reach `USER_SIGN_IN_FACTS` with `@Optional() @Inject(…)` without
 * importing this package: where the console is not loaded the port is unbound and the lists answer as they always
 * have. `UserModule`, `EmployeeModule` and `InviteModule` provide the scoped reads, `FeatureModule` the console's
 * switch.
 */
@Global()
@Module({
	imports: [UserModule, EmployeeModule, InviteModule, FeatureModule],
	providers: [
		AdminUserFactsReader,
		AdminUserFactsService,
		{ provide: USER_SIGN_IN_FACTS, useExisting: AdminUserFactsService }
	],
	exports: [USER_SIGN_IN_FACTS]
})
export class AdminUsersModule {}
