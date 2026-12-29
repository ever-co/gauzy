import { ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsOptional, ValidateNested } from 'class-validator';
import { UpdatePluginVersionDTO } from './update-plugin-version.dto';
import { UpdatePluginDTO } from './update-plugin.dto';

/** The version a partial update describes: the plugin of the path decides which one it is, so its id may be left out. */
export class PatchPluginVersionDTO extends PartialType(UpdatePluginVersionDTO) {}

/** A partial update of a plugin: the fields of the full update, none of them required. */
export class PatchPluginDTO extends PartialType(OmitType(UpdatePluginDTO, ['version'] as const)) {
	@ApiPropertyOptional({ type: PatchPluginVersionDTO, description: 'Updated version details for the plugin' })
	@IsOptional()
	@ValidateNested()
	@Type(() => PatchPluginVersionDTO)
	readonly version?: PatchPluginVersionDTO;
}
