import { FileStorageProviderEnum, PluginSourceType } from '@gauzy/contracts';
import { ApiHideProperty, ApiProperty, OmitType } from '@nestjs/swagger';
import { Transform, TransformFnParams } from 'class-transformer';
import { IsOptional, IsString } from 'class-validator';
import { PluginSource } from '../../domain/entities/plugin-source.entity';

/** Leaves out what a request states about a stored file. */
const setByUpload = (): undefined => undefined;

/** The address of an uploaded file comes from the storage; the other sources state their own. */
const statedUrl = ({ obj, value }: TransformFnParams): unknown => {
	if (obj?.type === PluginSourceType.GAUZY) {
		return undefined;
	}
	return value;
};

/**
 * A plugin source as a request describes it.
 *
 * Where an uploaded file is stored is decided by the upload: the row's file is served to every installer, and deleted
 * with the row, so a request naming one would reach files of others. A client may still send back what it read.
 */
export class PluginSourceDTO extends OmitType(PluginSource, [
	'id',
	'createdAt',
	'updatedAt',
	'deletedAt',
	'fullName',
	'url',
	'filePath',
	'fileKey',
	'storageProvider'
] as const) {
	@ApiProperty({ type: String, required: false, description: 'URL of the plugin source (CDN)' })
	@IsOptional()
	@IsString({ message: 'URL must be a string' })
	@Transform(statedUrl, { toClassOnly: true })
	url?: string;

	@ApiHideProperty()
	@IsOptional()
	@Transform(setByUpload, { toClassOnly: true })
	filePath?: string;

	@ApiHideProperty()
	@IsOptional()
	@Transform(setByUpload, { toClassOnly: true })
	fileKey?: string;

	@ApiHideProperty()
	@IsOptional()
	@Transform(setByUpload, { toClassOnly: true })
	storageProvider?: FileStorageProviderEnum;
}
