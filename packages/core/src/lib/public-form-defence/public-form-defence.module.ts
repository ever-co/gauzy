import { Module } from '@nestjs/common';
import { PUBLIC_FORM_DEFENCE } from '@gauzy/contracts';
import { PUBLIC_FORM_DEFENCE_CLOCK, SYSTEM_PUBLIC_FORM_DEFENCE_CLOCK } from './public-form-defence.clock';
import { PublicFormDefenceService } from './public-form-defence.service';

/**
 * The shared defence of the platform's public forms, offered as `PUBLIC_FORM_DEFENCE`.
 *
 * A feature with a public form imports this module, whichever other features are loaded. It has no table
 * and no route, and its only dependency is the optional, globally registered `EVER_REDIS_CLIENT`.
 */
@Module({
	providers: [
		{ provide: PUBLIC_FORM_DEFENCE_CLOCK, useValue: SYSTEM_PUBLIC_FORM_DEFENCE_CLOCK },
		PublicFormDefenceService,
		{ provide: PUBLIC_FORM_DEFENCE, useExisting: PublicFormDefenceService }
	],
	exports: [PublicFormDefenceService, PUBLIC_FORM_DEFENCE]
})
export class PublicFormDefenceModule {}
