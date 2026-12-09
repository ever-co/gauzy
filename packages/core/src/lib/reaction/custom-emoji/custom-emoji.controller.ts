import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ICustomEmojiView, ID } from '@gauzy/contracts';
import { Permissions } from '../../shared/decorators';
import { PermissionGuard, TenantPermissionGuard } from '../../shared/guards';
import { UUIDValidationPipe, UseValidationPipe } from '../../shared/pipes';
import { DISCUSSIONS_MANAGE_PERMISSION } from './custom-emoji.permissions';
import { CreateCustomEmojiDTO, CustomEmojiListQueryDTO } from './dto/custom-emoji.dto';
import { CustomEmojiService } from './custom-emoji.service';

/**
 * The custom emoji of an organization. Its members read them; adding and archiving takes the discussions manage
 * permission, so until the discussions plugin grants it nobody writes one.
 */
@ApiTags('CustomEmoji')
@UseGuards(TenantPermissionGuard, PermissionGuard)
@Controller('/custom-emoji')
export class CustomEmojiController {
	constructor(private readonly customEmojiService: CustomEmojiService) {}

	@ApiOperation({ summary: "List an organization's custom emoji by shortcode, archived ones on request" })
	@ApiResponse({ status: HttpStatus.OK })
	@ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'Not an organization of the caller' })
	@Get('/')
	@UseValidationPipe({ whitelist: true, transform: true })
	async findAll(@Query() query: CustomEmojiListQueryDTO): Promise<ICustomEmojiView[]> {
		return await this.customEmojiService.findAll(query);
	}

	@ApiOperation({ summary: 'Read a custom emoji, archived or not' })
	@ApiResponse({ status: HttpStatus.OK })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Not an emoji of an organization of the caller' })
	@Get('/:id')
	async findOne(@Param('id', UUIDValidationPipe) id: ID): Promise<ICustomEmojiView> {
		return await this.customEmojiService.findOne(id);
	}

	@ApiOperation({ summary: 'Add a custom emoji to an organization' })
	@ApiResponse({ status: HttpStatus.CREATED })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'A shortcode or a picture that does not hold' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'The shortcode is taken in the organization' })
	@Post('/')
	@HttpCode(HttpStatus.CREATED)
	@Permissions(DISCUSSIONS_MANAGE_PERMISSION)
	@UseValidationPipe({ whitelist: true, transform: true })
	async create(@Body() input: CreateCustomEmojiDTO): Promise<ICustomEmojiView> {
		return await this.customEmojiService.create(input);
	}

	@ApiOperation({ summary: 'Archive a custom emoji: out of the picker, still shown where it was used' })
	@ApiResponse({ status: HttpStatus.OK })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Not an emoji of an organization of the caller' })
	@Delete('/:id')
	@HttpCode(HttpStatus.OK)
	@Permissions(DISCUSSIONS_MANAGE_PERMISSION)
	async archive(@Param('id', UUIDValidationPipe) id: ID): Promise<ICustomEmojiView> {
		return await this.customEmojiService.archive(id);
	}
}
