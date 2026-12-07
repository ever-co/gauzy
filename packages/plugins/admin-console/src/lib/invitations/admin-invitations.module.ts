import { Module } from '@nestjs/common';
import { FeatureModule, InviteModule } from '@gauzy/core';
import { AdminConsoleUsage } from '../schedule/admin-console-usage';
import { AdminInvitationsPass } from './admin-invitations.pass';

/**
 * The console's follow-up of pending invitations, in the API: `InviteModule` provides the reminder and the expiry,
 * `FeatureModule` the console's switch per organization, and `AdminConsoleUsage` whether any tenant uses the console.
 * It declares no route.
 */
@Module({
	imports: [InviteModule, FeatureModule],
	providers: [AdminConsoleUsage, AdminInvitationsPass]
})
export class AdminInvitationsModule {}
