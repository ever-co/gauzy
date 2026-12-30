// @ts-nocheck
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { authManager } from '../common/auth-manager';
import { sanitizeForLogging } from '../common/error-utils';

import { registerTool, registerNoArgsTool } from './tool-helper';
import { TOOL_HINTS } from './tool-hints';
import { loginContextError } from './utils';
const logger = new Logger('TimerTools');

export const registerTimerTools = (server: McpServer) => {
	// Timer status tool
	registerTool(
		server,
		'timer_status',
		'Get the current timer status for the authenticated user',
		{}, // No parameters needed - uses authenticated user's context
		async () => {
			try {
				// Get default parameters from authenticated user
				const defaultParams = authManager.getDefaultParams();

				if (!defaultParams.tenantId || !defaultParams.organizationId) {
					throw loginContextError(
						'Tenant ID and Organization ID not available. Please ensure you are logged in and have an organization.'
					);
				}

				const params = {
					tenantId: defaultParams.tenantId,
					organizationId: defaultParams.organizationId
				};

				const response = await apiClient.get('/api/timesheet/timer/status', { params });

				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify(response, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error fetching timer status:', sanitizeForLogging(error));
				throw new Error(
					`Failed to fetch timer status: ${error instanceof Error ? error.message : 'Unknown error'}`
				);
			}
		},
		TOOL_HINTS.readOnly
	);

	// Start timer tool
	registerTool(
		server,
		'start_timer',
		'Start a timer for the authenticated user',
		{
			projectId: z.string().uuid().optional().describe('The project ID to track time for'),
			taskId: z.string().uuid().optional().describe('The task ID to track time for'),
			organizationContactId: z.string().uuid().optional().describe('The contact associated with this timer'),
			organizationTeamId: z.string().uuid().optional().describe('The team associated with this timer'),
			description: z.string().optional().describe('Description for the time entry'),
			logType: z
				.enum(['TRACKED', 'MANUAL', 'RESUMED', 'IDLE', 'VISITED'])
				.optional()
				.describe('Type of time log'),
			source: z
				.enum(['BROWSER', 'DESKTOP', 'MOBILE', 'UPWORK', 'HUBSTAFF', 'TEAMS', 'BROWSER_EXTENSION', 'CLOC'])
				.optional()
				.describe('Source of the timer'),
			isBillable: z.boolean().optional().describe('Whether the time is billable'),
			tags: z
				.array(z.string().uuid())
				.optional()
				.describe('IDs of the tags to file the time entry under (organization or tenant-wide tags)'),
			manualTimeSlot: z.boolean().optional().describe('Whether to use manual time slot')
		},
		async ({
			projectId,
			taskId,
			organizationContactId,
			organizationTeamId,
			description,
			logType,
			source,
			isBillable,
			tags,
			manualTimeSlot
		}) => {
			try {
				// Get default parameters from authenticated user
				const defaultParams = authManager.getDefaultParams();

				if (!defaultParams.tenantId || !defaultParams.organizationId) {
					throw loginContextError(
						'Tenant ID and Organization ID not available. Please ensure you are logged in and have an organization.'
					);
				}

				const startData = {
					tenantId: defaultParams.tenantId,
					organizationId: defaultParams.organizationId,
					...(projectId && { projectId }),
					...(taskId && { taskId }),
					...(organizationContactId && { organizationContactId }),
					...(organizationTeamId && { organizationTeamId }),
					...(description && { description }),
					logType: logType || 'TRACKED',
					source: source || 'BROWSER',
					...(isBillable !== undefined && { isBillable }),
					...(tags && { tags }),
					...(manualTimeSlot !== undefined && { manualTimeSlot })
				};

				const response = await apiClient.post('/api/timesheet/timer/start', startData);

				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify(response, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error starting timer:', sanitizeForLogging(error));
				throw new Error(`Failed to start timer: ${error instanceof Error ? error.message : 'Unknown error'}`);
			}
		},
		TOOL_HINTS.destructive
	);

	// Stop timer tool
	registerTool(
		server,
		'stop_timer',
		'Stop the running timer for the authenticated user',
		{
			description: z.string().optional().describe('Description for the time entry'),
			source: z
				.enum(['BROWSER', 'DESKTOP', 'MOBILE', 'UPWORK', 'HUBSTAFF', 'TEAMS', 'BROWSER_EXTENSION', 'CLOC'])
				.optional()
				.describe('Source of the timer'),
			manualTimeSlot: z.boolean().optional().describe('Whether to use manual time slot'),
			timeLogId: z
				.string()
				.uuid()
				.optional()
				.describe(
					'The run to stop: the ID of the running time log (timer_status answers it as lastLog). When another run is the running one, the stop is refused and that run goes on.'
				)
		},
		async ({ description, source, manualTimeSlot, timeLogId }) => {
			try {
				// Get default parameters from authenticated user
				const defaultParams = authManager.getDefaultParams();

				if (!defaultParams.tenantId || !defaultParams.organizationId) {
					throw loginContextError(
						'Tenant ID and Organization ID not available. Please ensure you are logged in and have an organization.'
					);
				}

				const stopData = {
					tenantId: defaultParams.tenantId,
					organizationId: defaultParams.organizationId,
					...(description && { description }),
					source: source || 'BROWSER',
					...(manualTimeSlot !== undefined && { manualTimeSlot }),
					...(timeLogId && { timeLogId })
				};

				const response = await apiClient.post('/api/timesheet/timer/stop', stopData);

				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify(response, null, 2)
						}
					]
				};
			} catch (error) {
				logger.error('Error stopping timer:', sanitizeForLogging(error));
				throw new Error(`Failed to stop timer: ${error instanceof Error ? error.message : 'Unknown error'}`);
			}
		},
		TOOL_HINTS.destructive
	);
};
