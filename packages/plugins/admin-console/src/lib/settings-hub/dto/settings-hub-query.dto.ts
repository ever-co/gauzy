import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/** The longest search the settings hub takes. */
export const SETTINGS_HUB_QUERY_MAX_LENGTH = 100;

/** `GET /admin/settings-hub?q=`: the search over page names and the settings they hold. */
export class SettingsHubQueryDTO {
	@ApiPropertyOptional({
		type: () => String,
		maxLength: SETTINGS_HUB_QUERY_MAX_LENGTH,
		description:
			'Matched against page names and the names and descriptions of their settings; left out, every page.'
	})
	@IsOptional()
	@IsString()
	@MaxLength(SETTINGS_HUB_QUERY_MAX_LENGTH)
	q?: string;
}
