import { Controller, HttpStatus, Get, Query, Post, Body, Param, Delete, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { ID, IGetJobPresetCriterionInput, PermissionsEnum } from '@gauzy/contracts';
import {
	PermissionGuard,
	Permissions,
	TenantPermissionGuard,
	UUIDValidationPipe,
	UseValidationPipe
} from '@gauzy/core';
import { JobPresetService } from './job-preset.service';
import { JobPreset } from './job-preset.entity';
import { JobPresetUpworkJobSearchCriterion } from './job-preset-upwork-job-search-criterion.entity';
import { CreateJobPresetDTO, JobPresetQueryDTO, SaveJobPresetCriterionDTO } from './dto';

/**
 * The job-search presets of the tenant and their criteria.
 *
 * The routes are the job-matching page's, which the web app opens to `ORG_JOB_MATCHING_VIEW` alone, so the
 * class states that grant for every route, the writes included (no edit grant of its own exists). They used
 * to state no guard and no permission, so any member of the tenant (VIEWER, EMPLOYEE, CANDIDATE) could list
 * the presets, create one, or add and delete its criteria.
 */
@ApiTags('JobSearchPreset')
@UseGuards(TenantPermissionGuard, PermissionGuard)
@Permissions(PermissionsEnum.ORG_JOB_MATCHING_VIEW)
@Controller('/job-preset')
export class JobSearchPresetController {
	private readonly jobPresetService: JobPresetService;

	constructor(jobPresetService: JobPresetService) {
		this.jobPresetService = jobPresetService;
	}

	/**
	 * Retrieves all employee job presets.
	 *
	 * @param input The query parameters for filtering job presets.
	 * @returns A Promise that resolves to the retrieved job presets.
	 */
	@ApiOperation({ summary: 'Find all employee job posts' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Found employee job presets',
		type: JobPreset
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Record not found'
	})
	@Get('/')
	@UseValidationPipe({ whitelist: true })
	getAll(@Query() input: JobPresetQueryDTO) {
		// Listing presets is a read. Never provision employees or load their credentials here.
		return this.jobPresetService.getAll(input);
	}

	/**
	 * Retrieves an employee job preset by its ID.
	 *
	 * @param presetId The ID of the job preset to retrieve.
	 * @param request The query parameters for filtering job presets.
	 * @returns A Promise that resolves to the retrieved job preset.
	 */
	@ApiOperation({ summary: 'Find an employee job preset by ID' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Found employee job preset',
		type: JobPreset
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Record not found'
	})
	@Get('/:id')
	async get(@Param('id', UUIDValidationPipe) presetId: ID, @Query() request: IGetJobPresetCriterionInput) {
		return await this.jobPresetService.get(presetId, request);
	}

	/**
	 * Retrieves job preset criteria for a specific job preset by its ID.
	 *
	 * @param presetId The ID of the job preset for which to retrieve criteria.
	 * @returns A Promise that resolves to the job preset criteria.
	 */
	@ApiOperation({ summary: 'Find job preset criteria by job preset ID' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Found job preset criteria',
		type: JobPresetUpworkJobSearchCriterion
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Record not found'
	})
	@Get('/:id/criterion')
	async getJobPresetCriterion(@Param('id', UUIDValidationPipe) presetId: ID) {
		return await this.jobPresetService.getJobPresetCriterion(presetId);
	}

	/**
	 * Creates a new job preset.
	 *
	 * @param request The job preset data.
	 * @returns A Promise that resolves to the created job preset.
	 */
	@ApiOperation({ summary: 'Create a new job preset' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Job preset created successfully',
		type: JobPreset
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid job preset data'
	})
	@Post('/')
	@UseValidationPipe()
	async createJobPreset(@Body() request: CreateJobPresetDTO) {
		return await this.jobPresetService.createJobPreset(request);
	}

	/**
	 * Saves or updates job preset criteria for a specific job preset.
	 *
	 * @param jobPresetId The ID of the job preset.
	 * @param request The criteria data to save or update.
	 * @returns A Promise that resolves to the saved or updated job preset criteria.
	 */
	@ApiOperation({ summary: 'Save or update job preset criteria' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Job preset criteria saved or updated successfully',
		type: JobPreset
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid job preset criteria data'
	})
	@Post('/:jobPresetId/criterion')
	@UseValidationPipe()
	async saveUpdate(
		@Param('jobPresetId', UUIDValidationPipe) jobPresetId: ID,
		@Body() request: SaveJobPresetCriterionDTO
	) {
		return await this.jobPresetService.saveJobPresetCriterion({
			...request,
			jobPresetId
		});
	}

	/**
	 * Deletes a job preset criterion by its ID.
	 *
	 * @param criterionId The ID of the job preset criterion to delete.
	 * @returns A Promise that resolves to the deleted job preset criterion.
	 */
	@ApiOperation({ summary: 'Delete job preset criterion by ID' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Job preset criterion deleted successfully',
		type: JobPreset
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Job preset criterion not found'
	})
	@Delete('/criterion/:criterionId')
	async deleteJobPresetCriterion(@Param('criterionId', UUIDValidationPipe) criterionId: ID) {
		return await this.jobPresetService.deleteJobPresetCriterion(criterionId);
	}
}
