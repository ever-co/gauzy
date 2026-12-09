import { ApiProperty } from '@nestjs/swagger';
import { IsObject } from 'class-validator';

/**
 * `PUT /admin/installation/settings`: new values of the installation's global settings, by setting key. Each value is
 * checked against its setting's kind by the service, which refuses the whole change when one is wrong.
 */
export class InstallationSettingsUpdateDTO {
	@ApiProperty({
		type: 'object',
		additionalProperties: true,
		description:
			'By setting key: true or false for a switch, a positive whole number, or an http or https address without credentials.'
	})
	@IsObject()
	values: Record<string, unknown>;
}
