import {
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	HttpStatus,
	Param,
	Post,
	Put,
	Query,
	UseGuards
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { FeatureFlag } from '@gauzy/common';
import { ID, IPagination, IPerformanceScope, IPerformanceSetupRemoval } from '@gauzy/contracts';
import {
	FeatureFlagGuard,
	PermissionGuard,
	Permissions,
	TenantPermissionGuard,
	UseValidationPipe,
	UUIDValidationPipe
} from '@gauzy/core';
import { PerformanceReviewsFeatures } from '../performance-reviews.features';
import { PerformanceReviewsPermissions } from '../performance-reviews.permissions';
import { PerformanceScopeService } from '../performance-scope.service';
import {
	CreateFocusAreaDTO,
	CreateRatingCriterionDTO,
	CreateRatingScaleDTO,
	PerformanceOrganizationQueryDTO,
	PerformanceSetupQueryDTO,
	UpdateFocusAreaDTO,
	UpdateRatingCriterionDTO,
	UpdateRatingScaleDTO
} from './dto';
import { FocusArea } from './focus-area.entity';
import { FocusAreaService } from './focus-area.service';
import { PerformanceFirstEnableService } from './performance-first-enable.service';
import { RatingCriterion } from './rating-criterion.entity';
import { RatingCriterionService } from './rating-criterion.service';
import { RatingScale } from './rating-scale.entity';
import { RatingScaleService } from './rating-scale.service';

const { PERFORMANCE_SETTINGS_EDIT } = PerformanceReviewsPermissions;

/**
 * The setup every review builds on: focus areas, rating criteria and rating scales. Any member of the organization
 * reads it, since forms, goals and reviews show it; changing it takes `PERFORMANCE_SETTINGS_EDIT`.
 */
@ApiTags('Performance')
@ApiBearerAuth()
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(PerformanceReviewsFeatures.PERFORMANCE_REVIEWS)
@Controller('/performance')
export class PerformanceSetupController {
	constructor(
		private readonly scopes: PerformanceScopeService,
		private readonly firstEnable: PerformanceFirstEnableService,
		private readonly focusAreas: FocusAreaService,
		private readonly criteria: RatingCriterionService,
		private readonly scales: RatingScaleService
	) {}

	// -------------------------------------------------------------- focus areas

	@ApiOperation({ summary: 'List the focus areas by name' })
	@Get('/focus-areas')
	@UseValidationPipe({ transform: true, whitelist: true })
	async listFocusAreas(@Query() query: PerformanceSetupQueryDTO): Promise<IPagination<FocusArea>> {
		return this.focusAreas.list(await this.scopeOf(query.organizationId), query.isActive);
	}

	@ApiOperation({ summary: 'Get a focus area' })
	@Get('/focus-areas/:id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async getFocusArea(
		@Param('id', UUIDValidationPipe) id: ID,
		@Query() query: PerformanceOrganizationQueryDTO
	): Promise<FocusArea> {
		return this.focusAreas.get(id, await this.scopeOf(query.organizationId));
	}

	@ApiOperation({ summary: 'Create a focus area' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'Another focus area has the name' })
	@Permissions(PERFORMANCE_SETTINGS_EDIT)
	@Post('/focus-areas')
	@UseValidationPipe({ transform: true, whitelist: true })
	async createFocusArea(@Body() input: CreateFocusAreaDTO): Promise<FocusArea> {
		return this.focusAreas.createFocusArea(input, await this.scopeOf(input.organizationId));
	}

	@ApiOperation({ summary: 'Change a focus area' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'Another focus area has the name' })
	@HttpCode(HttpStatus.ACCEPTED)
	@Permissions(PERFORMANCE_SETTINGS_EDIT)
	@Put('/focus-areas/:id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async updateFocusArea(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() input: UpdateFocusAreaDTO
	): Promise<FocusArea> {
		return this.focusAreas.updateFocusArea(id, input, await this.scopeOf(input.organizationId));
	}

	@ApiOperation({ summary: 'Delete a focus area, or deactivate it when a template or a goal uses it' })
	@HttpCode(HttpStatus.ACCEPTED)
	@Permissions(PERFORMANCE_SETTINGS_EDIT)
	@Delete('/focus-areas/:id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async removeFocusArea(
		@Param('id', UUIDValidationPipe) id: ID,
		@Query() query: PerformanceOrganizationQueryDTO
	): Promise<IPerformanceSetupRemoval> {
		return this.focusAreas.remove(id, await this.scopeOf(query.organizationId));
	}

	// -------------------------------------------------------------- criteria

	@ApiOperation({ summary: 'List the rating criteria by name' })
	@Get('/criteria')
	@UseValidationPipe({ transform: true, whitelist: true })
	async listCriteria(@Query() query: PerformanceSetupQueryDTO): Promise<IPagination<RatingCriterion>> {
		return this.criteria.list(await this.scopeOf(query.organizationId), query.isActive);
	}

	@ApiOperation({ summary: 'Get a rating criterion' })
	@Get('/criteria/:id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async getCriterion(
		@Param('id', UUIDValidationPipe) id: ID,
		@Query() query: PerformanceOrganizationQueryDTO
	): Promise<RatingCriterion> {
		return this.criteria.get(id, await this.scopeOf(query.organizationId));
	}

	@ApiOperation({ summary: 'Create a rating criterion' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'Another criterion has the name' })
	@Permissions(PERFORMANCE_SETTINGS_EDIT)
	@Post('/criteria')
	@UseValidationPipe({ transform: true, whitelist: true })
	async createCriterion(@Body() input: CreateRatingCriterionDTO): Promise<RatingCriterion> {
		return this.criteria.createCriterion(input, await this.scopeOf(input.organizationId));
	}

	@ApiOperation({ summary: 'Change a rating criterion' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'Another criterion has the name' })
	@HttpCode(HttpStatus.ACCEPTED)
	@Permissions(PERFORMANCE_SETTINGS_EDIT)
	@Put('/criteria/:id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async updateCriterion(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() input: UpdateRatingCriterionDTO
	): Promise<RatingCriterion> {
		return this.criteria.updateCriterion(id, input, await this.scopeOf(input.organizationId));
	}

	@ApiOperation({ summary: 'Delete a rating criterion, or deactivate it when a template uses it' })
	@HttpCode(HttpStatus.ACCEPTED)
	@Permissions(PERFORMANCE_SETTINGS_EDIT)
	@Delete('/criteria/:id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async removeCriterion(
		@Param('id', UUIDValidationPipe) id: ID,
		@Query() query: PerformanceOrganizationQueryDTO
	): Promise<IPerformanceSetupRemoval> {
		return this.criteria.remove(id, await this.scopeOf(query.organizationId));
	}

	// -------------------------------------------------------------- scales

	@ApiOperation({ summary: 'List the rating scales by name, with their points and bands' })
	@Get('/scales')
	@UseValidationPipe({ transform: true, whitelist: true })
	async listScales(@Query() query: PerformanceSetupQueryDTO): Promise<IPagination<RatingScale>> {
		return this.scales.list(await this.scopeOf(query.organizationId), query.isActive);
	}

	@ApiOperation({ summary: 'Get a rating scale' })
	@Get('/scales/:id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async getScale(
		@Param('id', UUIDValidationPipe) id: ID,
		@Query() query: PerformanceOrganizationQueryDTO
	): Promise<RatingScale> {
		return this.scales.get(id, await this.scopeOf(query.organizationId));
	}

	@ApiOperation({ summary: 'Create a rating scale' })
	@ApiResponse({
		status: HttpStatus.CONFLICT,
		description: 'Another scale has the name, or an inactive scale would be the default'
	})
	@Permissions(PERFORMANCE_SETTINGS_EDIT)
	@Post('/scales')
	@UseValidationPipe({ transform: true, whitelist: true })
	async createScale(@Body() input: CreateRatingScaleDTO): Promise<RatingScale> {
		return this.scales.createScale(input, await this.scopeOf(input.organizationId));
	}

	@ApiOperation({ summary: 'Change a rating scale, or make it the default' })
	@ApiResponse({
		status: HttpStatus.CONFLICT,
		description: 'Another scale has the name, or the organization would be left without an active default'
	})
	@HttpCode(HttpStatus.ACCEPTED)
	@Permissions(PERFORMANCE_SETTINGS_EDIT)
	@Put('/scales/:id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async updateScale(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() input: UpdateRatingScaleDTO
	): Promise<RatingScale> {
		return this.scales.updateScale(id, input, await this.scopeOf(input.organizationId));
	}

	@ApiOperation({ summary: 'Delete a rating scale, or deactivate it when a template uses it' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'The scale is the default' })
	@HttpCode(HttpStatus.ACCEPTED)
	@Permissions(PERFORMANCE_SETTINGS_EDIT)
	@Delete('/scales/:id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async removeScale(
		@Param('id', UUIDValidationPipe) id: ID,
		@Query() query: PerformanceOrganizationQueryDTO
	): Promise<IPerformanceSetupRemoval> {
		return this.scales.remove(id, await this.scopeOf(query.organizationId));
	}

	/** The organization of the request, with its starter setup in place. */
	private async scopeOf(organizationId: ID | null | undefined): Promise<IPerformanceScope> {
		const scope = await this.scopes.resolve(organizationId);
		await this.firstEnable.ensureStarted(scope);
		return scope;
	}
}
