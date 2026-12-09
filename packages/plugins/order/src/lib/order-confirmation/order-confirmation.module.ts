import { Module } from '@nestjs/common';
import { EmailSendModule, FeatureModule, RolePermissionModule } from '@gauzy/core';
import { OrderModule } from '../order.module';
import { OrderConfirmationController } from './order-confirmation.controller';
import { OrderConfirmationResolver } from './order-confirmation.resolver';
import { OrderConfirmationService } from './order-confirmation.service';

/**
 * The order confirmation email, its resend route and its GraphQL mutation.
 *
 * Imported by `OrderPlatformAdaptersModule`, which only the process that serves the routes imports, and never by the
 * order module: the order module is also hosted by the worker, which serves no route.
 */
@Module({
	imports: [
		// The controller is guarded: the permission guard resolves the caller's grants, the feature guard its toggles.
		RolePermissionModule,
		FeatureModule,
		EmailSendModule,
		OrderModule
	],
	controllers: [OrderConfirmationController],
	providers: [OrderConfirmationService, OrderConfirmationResolver],
	exports: [OrderConfirmationService]
})
export class OrderConfirmationModule {}
