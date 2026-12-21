// @ts-nocheck
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { authManager } from '../common/auth-manager';
import { sanitizeErrorMessage, sanitizeForLogging } from '../common/error-utils';
import { CurrenciesEnum } from '../input-schemas';

import { registerTool, registerNoArgsTool } from './tool-helper';
import { TOOL_HINTS } from './tool-hints';
import {
	applyInTurn,
	buildListQuery,
	countByGroup,
	getCurrentEmployeeId,
	isWithinDates,
	loginContextError,
	readAllPages
} from './utils';
const logger = new Logger('ProjectTools');

/**
 * Helper function to convert startDate and endDate strings to Date objects
 * @param data - Object that may contain startDate and endDate properties
 * @returns New object with converted dates
 */
const convertProjectDates = <T extends { startDate?: any; endDate?: any }>(data: T): T => {
	return {
		...data,
		startDate: data.startDate ? new Date(data.startDate) : undefined,
		endDate: data.endDate ? new Date(data.endDate) : undefined
	};
};

export const registerProjectTools = (server: McpServer) => {
	// Get projects tool
	registerTool(
		server,
		'get_projects',
		"Get list of projects for the authenticated user's organization",
		{
			name: z.string().optional().describe('Filter by project name (partial match)'),
			code: z.string().optional().describe('Filter by project code'),
			public: z.boolean().optional().describe('Filter by public/private projects'),
			billing: z.string().optional().describe('Filter by billing type'),
			currency: CurrenciesEnum.optional().describe('Filter by currency'),
			page: z.number().optional().default(1).describe('Page number for pagination'),
			limit: z.number().optional().default(10).describe('Number of items per page'),
			relations: z
				.array(z.string())
				.optional()
				.describe('Relations to include (e.g., ["members", "teams", "tasks", "tags"])'),
			usePaginationEndpoint: z
				.boolean()
				.optional()
				.default(false)
				.describe('Use pagination endpoint for advanced pagination features')
		},
		async ({
			name,
			code,
			public: isPublic,
			billing,
			currency,
			page = 1,
			limit = 10,
			relations,
			usePaginationEndpoint = false
		}) => {
			try {
				// Get default parameters from authenticated user
				const defaultParams = authManager.getDefaultParams();

				if (!defaultParams.organizationId) {
					throw loginContextError(
						'Organization ID not available. Please ensure you are logged in and have an organization.'
					);
				}

				const params = buildListQuery(
					defaultParams,
					{ name, code, public: isPublic, billing, currency },
					{ page, limit, relations, skipIsPage: usePaginationEndpoint }
				);

				const endpoint = usePaginationEndpoint
					? '/api/organization-projects/pagination'
					: '/api/organization-projects';
				const response = await apiClient.get(endpoint, { params });

				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify(response, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error fetching projects:', sanitizeForLogging(error));
				throw new Error(`Failed to fetch projects: ${sanitizeErrorMessage(error)}`);
			}
		},
		TOOL_HINTS.readOnly
	);

	// Get project count tool
	registerTool(
		server,
		'get_project_count',
		"Get project count in the authenticated user's organization",
		{
			public: z.boolean().optional().describe('Filter by public/private projects'),
			billing: z.string().optional().describe('Filter by billing type')
		},
		async ({ public: isPublic, billing }) => {
			try {
				// Get default parameters from authenticated user
				const defaultParams = authManager.getDefaultParams();

				if (!defaultParams.organizationId) {
					throw loginContextError(
						'Organization ID not available. Please ensure you are logged in and have an organization.'
					);
				}

				const params = {
					organizationId: defaultParams.organizationId,
					...(defaultParams.tenantId && { tenantId: defaultParams.tenantId }),
					...(isPublic !== undefined && { public: isPublic }),
					...(billing && { billing })
				};

				const response = await apiClient.get('/api/organization-projects/count', { params });

				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify({ count: response }, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error fetching project count:', sanitizeForLogging(error));
				throw new Error(`Failed to fetch project count: ${sanitizeErrorMessage(error)}`);
			}
		},
		TOOL_HINTS.readOnly
	);

	// Get projects by employee tool
	registerTool(
		server,
		'get_projects_by_employee',
		'Get projects assigned to a specific employee',
		{
			employeeId: z.string().uuid().describe('The employee ID'),
			public: z.boolean().optional().describe('Filter by public/private projects'),
			page: z.number().optional().default(1).describe('Page number'),
			limit: z.number().optional().default(10).describe('Items per page')
		},
		async ({ employeeId, public: isPublic, page = 1, limit = 10 }) => {
			try {
				// Get default parameters from authenticated user
				const defaultParams = authManager.getDefaultParams();

				if (!defaultParams.organizationId) {
					throw loginContextError(
						'Organization ID not available. Please ensure you are logged in and have an organization.'
					);
				}

				const params = {
					organizationId: defaultParams.organizationId,
					...(defaultParams.tenantId && { tenantId: defaultParams.tenantId }),
					...(isPublic !== undefined && { public: isPublic }),
					page,
					limit
				};

				const response = await apiClient.get(`/api/organization-projects/employee/${employeeId}`, { params });

				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify(response, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error fetching projects by employee:', sanitizeForLogging(error));
				throw new Error(`Failed to fetch projects by employee: ${sanitizeErrorMessage(error)}`);
			}
		},
		TOOL_HINTS.readOnly
	);

	// Get my projects tool
	registerTool(
		server,
		'get_my_projects',
		'Get projects assigned to the current authenticated user',
		{
			public: z.boolean().optional().describe('Filter by public/private projects'),
			page: z.number().optional().default(1).describe('Page number'),
			limit: z.number().optional().default(10).describe('Items per page')
		},
		async ({ public: isPublic, page = 1, limit = 10 }) => {
			try {
				// Get default parameters from authenticated user
				const defaultParams = authManager.getDefaultParams();

				if (!defaultParams.organizationId) {
					throw loginContextError(
						'Organization ID not available. Please ensure you are logged in and have an organization.'
					);
				}

				const params = {
					organizationId: defaultParams.organizationId,
					...(defaultParams.tenantId && { tenantId: defaultParams.tenantId }),
					...(isPublic !== undefined && { public: isPublic }),
					page,
					limit
				};

				const employeeId = await getCurrentEmployeeId();
				const response = await apiClient.get(`/api/organization-projects/employee/${employeeId}`, { params });

				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify(response, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error fetching my projects:', sanitizeForLogging(error));
				throw new Error(`Failed to fetch my projects: ${sanitizeErrorMessage(error)}`);
			}
		},
		TOOL_HINTS.readOnly
	);

	// Get project by ID tool
	registerTool(
		server,
		'get_project',
		'Get a specific project by ID',
		{
			id: z.string().uuid().describe('The project ID'),
			relations: z
				.array(z.string())
				.optional()
				.describe('Relations to include (e.g., ["members", "teams", "tasks", "tags", "image"])')
		},
		async ({ id, relations }) => {
			try {
				// Get default parameters from authenticated user
				const defaultParams = authManager.getDefaultParams();

				if (!defaultParams.organizationId) {
					throw loginContextError(
						'Organization ID not available. Please ensure you are logged in and have an organization.'
					);
				}
				const params = {
					organizationId: defaultParams.organizationId,
					...(defaultParams.tenantId && { tenantId: defaultParams.tenantId }),
					...(relations && { relations })
				};

				const response = await apiClient.get(`/api/organization-projects/${id}`, { params });

				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify(response, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error fetching project:', sanitizeForLogging(error));
				throw new Error(`Failed to fetch project: ${sanitizeErrorMessage(error)}`);
			}
		},
		TOOL_HINTS.readOnly
	);

	// Create project tool
	registerTool(
		server,
		'create_project',
		"Create a new project in the authenticated user's organization",
		{
			project_data: z
				.object({
					name: z.string().describe('The name of the project (required)')
				})
				.passthrough()
				.describe('The data for creating the project')
		},
		async ({ project_data }) => {
			try {
				// Get default parameters from authenticated user
				const defaultParams = authManager.getDefaultParams();

				if (!defaultParams.organizationId) {
					throw loginContextError(
						'Organization ID not available. Please ensure you are logged in and have an organization.'
					);
				}

				const createData = convertProjectDates({
					...project_data,
					organizationId: defaultParams.organizationId,
					...(defaultParams.tenantId && { tenantId: defaultParams.tenantId })
				});

				const response = await apiClient.post('/api/organization-projects', createData);

				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify(response, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error creating project:', sanitizeForLogging(error));
				throw new Error(`Failed to create project: ${sanitizeErrorMessage(error)}`);
			}
		},
		TOOL_HINTS.write
	);

	// Update project tool
	registerTool(
		server,
		'update_project',
		'Update an existing project',
		{
			id: z.string().uuid().describe('The project ID'),
			project_data: z.record(z.string(), z.any()).describe('The data for updating the project')
		},
		async ({ id, project_data }) => {
			try {
				// Retrieve and validate organization/tenant context
				const defaultParams = authManager.getDefaultParams();
				if (!defaultParams.organizationId) {
					throw loginContextError(
						'Organization context is missing. Please ensure you are logged in with an organization.'
					);
				}
				const existing = await apiClient.get(`/api/organization-projects/${id}`, { params: defaultParams });
				if (!existing) throw new Error('Project not found or access denied');
				const updateData = convertProjectDates({
					...project_data,
					organizationId: defaultParams.organizationId,
					...(defaultParams.tenantId && { tenantId: defaultParams.tenantId })
				});

				const response = await apiClient.put(`/api/organization-projects/${id}`, updateData, {
					params: defaultParams
				});

				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify(response, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error updating project:', sanitizeForLogging(error));
				throw new Error(`Failed to update project: ${sanitizeErrorMessage(error)}`);
			}
		},
		TOOL_HINTS.destructive
	);

	// Delete project tool
	registerTool(
		server,
		'delete_project',
		'Delete a project',
		{
			id: z.string().uuid().describe('The project ID')
		},
		async ({ id }) => {
			try {
				const defaultParams = authManager.getDefaultParams();
				if (!defaultParams.organizationId) {
					throw loginContextError(
						'Organization ID not available. Please ensure you are logged in and have an organization.'
					);
				}
				const params = {
					organizationId: defaultParams.organizationId,
					...(defaultParams.tenantId && { tenantId: defaultParams.tenantId })
				};
				const response = await apiClient.delete(`/api/organization-projects/${id}`, { params });
				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify(response || { success: true, id }, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error deleting project:', sanitizeForLogging(error));
				throw new Error(`Failed to delete project: ${sanitizeErrorMessage(error)}`);
			}
		},
		TOOL_HINTS.idempotentDestructive
	);

	// Bulk create projects tool
	registerTool(
		server,
		'bulk_create_projects',
		"Create multiple projects in bulk for the authenticated user's organization",
		{
			projects: z
				.array(
					z
						.object({
							name: z.string().describe('The name of the project (required)')
						})
						.passthrough()
						.describe('Project data')
				)
				.describe('Array of project data to create')
		},
		async ({ projects }) => {
			try {
				// Get default parameters from authenticated user
				const defaultParams = authManager.getDefaultParams();

				if (!defaultParams.organizationId) {
					throw loginContextError(
						'Organization ID not available. Please ensure you are logged in and have an organization.'
					);
				}

				// Add organization and tenant ID to each project
				const projectsWithDefaults = projects.map((project) =>
					convertProjectDates({
						...project,
						organizationId: defaultParams.organizationId,
						...(defaultParams.tenantId && { tenantId: defaultParams.tenantId })
					})
				);

				const response = await applyInTurn(projectsWithDefaults, (project) =>
					apiClient.post('/api/organization-projects', project)
				);

				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify(response, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error bulk creating projects:', sanitizeForLogging(error));
				throw new Error(`Failed to bulk create projects: ${sanitizeErrorMessage(error)}`);
			}
		},
		TOOL_HINTS.write
	);

	// Bulk update projects tool
	registerTool(
		server,
		'bulk_update_projects',
		'Update multiple projects in bulk',
		{
			updates: z
				.array(
					z.object({
						id: z.string().uuid().describe('The project ID'),
						data: z.record(z.string(), z.any()).describe('The data to update')
					})
				)
				.describe('Array of project updates')
		},
		async ({ updates }) => {
			try {
				const defaultParams = authManager.getDefaultParams();
				if (!defaultParams.organizationId) {
					throw loginContextError(
						'Organization ID not available. Please ensure you are logged in and have an organization.'
					);
				}
				// Process date conversions for each update
				const processedUpdates = updates.map((update) => ({
					...update,
					data: convertProjectDates({
						...update.data,
						organizationId: defaultParams.organizationId,
						...(defaultParams.tenantId && { tenantId: defaultParams.tenantId })
					})
				}));

				const response = await applyInTurn(processedUpdates, ({ id, data }) =>
					apiClient.put(`/api/organization-projects/${id}`, data, { params: defaultParams })
				);

				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify(response, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error bulk updating projects:', sanitizeForLogging(error));
				throw new Error(`Failed to bulk update projects: ${sanitizeErrorMessage(error)}`);
			}
		},
		TOOL_HINTS.destructive
	);

	// Bulk delete projects tool
	registerTool(
		server,
		'bulk_delete_projects',
		'Delete multiple projects in bulk',
		{
			ids: z.array(z.string().uuid()).describe('Array of project IDs to delete')
		},
		async ({ ids }) => {
			try {
				const defaultParams = authManager.getDefaultParams();
				if (!defaultParams.organizationId) {
					throw loginContextError(
						'Organization ID not available. Please ensure you are logged in and have an organization.'
					);
				}
				const params = {
					organizationId: defaultParams.organizationId,
					...(defaultParams.tenantId && { tenantId: defaultParams.tenantId })
				};
				await applyInTurn(ids, (id) => apiClient.delete(`/api/organization-projects/${id}`, { params }));

				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify({ success: true, deletedIds: ids }, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error bulk deleting projects:', sanitizeForLogging(error));
				throw new Error(`Failed to bulk delete projects: ${sanitizeErrorMessage(error)}`);
			}
		},
		TOOL_HINTS.idempotentDestructive
	);

	// Get project statistics tool
	registerTool(
		server,
		'get_project_statistics',
		"Get project statistics for the authenticated user's organization",
		{
			projectId: z.string().uuid().optional().describe('Filter by specific project ID'),
			employeeId: z.string().uuid().optional().describe('Filter by employee ID'),
			startDate: z.string().optional().describe('Start date for statistics (ISO format)'),
			endDate: z.string().optional().describe('End date for statistics (ISO format)')
		},
		async ({ projectId, employeeId, startDate, endDate }) => {
			try {
				// Get default parameters from authenticated user
				const defaultParams = authManager.getDefaultParams();

				if (!defaultParams.organizationId) {
					throw loginContextError(
						'Organization ID not available. Please ensure you are logged in and have an organization.'
					);
				}

				// No statistics route: count the projects the pagination route lists, created in the date range
				const where = { id: projectId, ...(employeeId && { members: { employeeId } }) };
				const projects = (
					await readAllPages<{ createdAt?: string; billing?: string; currency?: string; public?: boolean }>(
						'/api/organization-projects/pagination',
						(page, take) => buildListQuery(defaultParams, where, { page, limit: take, skipIsPage: true })
					)
				).filter(({ createdAt }) => isWithinDates(createdAt, startDate, endDate));
				const response = {
					total: projects.length,
					...countByGroup(projects, {
						byBilling: ({ billing }) => billing,
						byCurrency: ({ currency }) => currency,
						byVisibility: (project) => (project.public ? 'public' : 'private')
					})
				};

				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify(response, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error fetching project statistics:', sanitizeForLogging(error));
				throw new Error(`Failed to fetch project statistics: ${sanitizeErrorMessage(error)}`);
			}
		},
		TOOL_HINTS.readOnly
	);

	// Assign project to employee tool
	registerTool(
		server,
		'assign_project_to_employee',
		'Assign a project to an employee',
		{
			projectId: z.string().uuid().describe('The project ID'),
			employeeId: z.string().uuid().describe('The employee ID')
		},
		async ({ projectId, employeeId }) => {
			try {
				// Get default parameters from authenticated user
				const defaultParams = authManager.getDefaultParams();

				if (!defaultParams.organizationId) {
					throw loginContextError(
						'Organization ID not available. Please ensure you are logged in and have an organization.'
					);
				}

				const response = await apiClient.put('/api/organization-projects/employee', {
					addedProjectIds: [projectId],
					member: { id: employeeId },
					organizationId: defaultParams.organizationId,
					...(defaultParams.tenantId && { tenantId: defaultParams.tenantId })
				});

				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify(response, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error assigning project to employee:', sanitizeForLogging(error));
				throw new Error(`Failed to assign project to employee: ${sanitizeErrorMessage(error)}`);
			}
		},
		TOOL_HINTS.write
	);

	// Unassign project from employee tool
	registerTool(
		server,
		'unassign_project_from_employee',
		'Unassign a project from an employee',
		{
			projectId: z.string().uuid().describe('The project ID'),
			employeeId: z.string().uuid().describe('The employee ID')
		},
		async ({ projectId, employeeId }) => {
			try {
				// Get default parameters from authenticated user
				const defaultParams = authManager.getDefaultParams();

				if (!defaultParams.organizationId) {
					throw loginContextError(
						'Organization ID not available. Please ensure you are logged in and have an organization.'
					);
				}

				const response = await apiClient.put('/api/organization-projects/employee', {
					removedProjectIds: [projectId],
					member: { id: employeeId },
					organizationId: defaultParams.organizationId,
					...(defaultParams.tenantId && { tenantId: defaultParams.tenantId })
				});

				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify(response, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error unassigning project from employee:', sanitizeForLogging(error));
				throw new Error(`Failed to unassign project from employee: ${sanitizeErrorMessage(error)}`);
			}
		},
		TOOL_HINTS.idempotentDestructive
	);
};
