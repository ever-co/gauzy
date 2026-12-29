import { Controller, Get, Param, HttpStatus, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { pick } from 'underscore';
import { ILanguage, IPagination } from '@gauzy/contracts';
import { Public } from '@gauzy/common';
import { IFindManyOptions } from '../core/crud/icrud.service';
import { Language } from './language.entity';
import { LanguageService } from './language.service';

/** What a public read may state: which languages it answers, in which order and how many. Never what is joined. */
const LANGUAGE_FIND_OPTIONS = ['where', 'order', 'select', 'take', 'skip', 'withDeleted'] as const;

/**
 * The find options of a query string that concern the languages themselves. Anything else is ignored, as an unknown
 * parameter always was (`is_system`, which the clients send).
 */
function languageFindOptions(query: Record<string, unknown>): IFindManyOptions<Language> {
	return pick(query, ...LANGUAGE_FIND_OPTIONS) as IFindManyOptions<Language>;
}

@ApiTags('Languages')
@Controller('/languages')
export class LanguageController {
	constructor(private readonly languageService: LanguageService) {}

	@ApiOperation({ summary: 'Find all language.' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Found language',
		type: Language
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Record not found'
	})
	@Get()
	@Public()
	async findAll(@Query() query: Record<string, unknown>): Promise<IPagination<ILanguage>> {
		return this.languageService.findAll(languageFindOptions(query));
	}

	@Get('getByName/:name')
	@Public()
	async findByName(@Param('name') name: string): Promise<ILanguage> {
		return this.languageService.findOneByName(name);
	}
}
