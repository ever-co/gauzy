import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { version } from './common/version';
import { sanitizeErrorMessage, sanitizeForLogging } from './common/error-utils';
import { toolFailureForLog } from './common/tool-failure-log';
import { SERVER_INSTRUCTIONS } from './common/server-instructions';
import { TransportFactory, TransportResult } from './transports';
import { sessionManager } from './session/session-manager';
import { registerAllMcpTools } from './tools/register-all-tools';
import { collaborationScopesOf, isCollaborationTool } from './tools/collaboration/scopes';
import { restrictCollaborationTools } from './tools/collaboration';
import { restrictGrantedTools, sessionToolGroupGrant } from './tools/tool-group-grants';
import { hasPrivateArguments } from './tools/tool-metadata';
import { holdToolsForSignIn } from './tools/sign-in-wait';

const logger = new Logger('McpServer');

/**
 * Tool descriptor interface for consistent tool representation
 */
export interface ToolDescriptor {
	name: string;
	description: string;
	inputSchema: {
		type: string;
		properties?: Record<string, unknown>;
		required?: string[];
		additionalProperties?: boolean;
		$schema?: string;
		definitions?: Record<string, unknown>;
		[key: string]: unknown;
	};
	/** The hints the tool declares (read-only, destructive, idempotent, open world), when it declares them. */
	annotations?: ToolAnnotations;
}

/** What a transport gives a tool call besides its name and arguments */
export interface InvokeToolOptions {
	/**
	 * Aborted by the transport when the caller cancels the call or goes away. The tool gets it as a tool called over
	 * stdio gets the SDK's: a call held for the sign-in in flight does not run once it is aborted.
	 */
	signal?: AbortSignal;
}

/**
 * Extended MCP Server with public tool access methods
 */
export class ExtendedMcpServer extends McpServer {
	/**
	 * An SDK transport (stdio) lists and calls the tools itself, without the per-request scope checks of the HTTP and
	 * WebSocket transports: the collaboration tools the deployment's fallback scopes (`GAUZY_MCP_TOOLS_SCOPES`, else
	 * every scope of the enabled groups) do not allow are removed first, so its client sees no such tool. So are the
	 * tools of the groups added since that those scopes do not grant: the writes of a group granted only for reading.
	 */
	override async connect(transport: Transport): Promise<void> {
		restrictCollaborationTools(this, collaborationScopesOf(undefined));
		restrictGrantedTools(this, sessionToolGroupGrant());
		return super.connect(transport);
	}

	/**
	 * Helper to detect Zod schemas more robustly
	 */
	private isZodSchema(obj: any): boolean {
		return (
			obj &&
			typeof obj === 'object' &&
			obj._def &&
			typeof obj._def === 'object' &&
			typeof obj.parse === 'function' &&
			typeof obj.safeParse === 'function'
		);
	}

	/**
	 * Zod 4 schemas carry `_zod`: the classic objects of `registerTool`, and the mini objects the SDK builds from the
	 * shape given to `tool()`, which have no `_def`.
	 */
	private isZod4Schema(obj: unknown): obj is z.core.$ZodType {
		if (typeof obj !== 'object' || obj === null) {
			return false;
		}
		return '_zod' in obj;
	}

	/**
	 * Get list of all registered tools in a consistent format
	 */
	public async listTools(): Promise<ToolDescriptor[]> {
		try {
			const toolsList: ToolDescriptor[] = [];

			// Access the tools from the server's internal state
			interface McpServerWithRegisteredTools {
				_registeredTools: Record<string, unknown>;
			}
			const serverInternal = this as unknown as McpServerWithRegisteredTools;

			// Ensure _registeredTools is a plain object before iterating
			if (
				serverInternal._registeredTools &&
				Object.prototype.toString.call(serverInternal._registeredTools) === '[object Object]'
			) {
				// Tools are stored as a plain object - iterate only own properties
				for (const name in serverInternal._registeredTools) {
					if (!Object.prototype.hasOwnProperty.call(serverInternal._registeredTools, name)) {
						continue;
					}

					const tool = serverInternal._registeredTools[name];
					const toolData = tool as any;

					// Convert Zod schema to JSON schema if needed
					let inputSchema: {
						type: string;
						properties: Record<string, unknown>;
						required: string[];
						additionalProperties?: boolean;
						[key: string]: unknown;
					} = {
						type: 'object',
						properties: {},
						required: [],
						additionalProperties: false
					};

					if (toolData.inputSchema) {
						try {
							if (this.isZod4Schema(toolData.inputSchema)) {
								// The conversion the SDK's tools/list makes over stdio (draft-07, input side), so a tool
								// lists the same parameters on every transport. zod-to-json-schema only reads Zod 3: it
								// answers a Zod 4 object with an empty definition.
								inputSchema = z.toJSONSchema(toolData.inputSchema, {
									target: 'draft-7',
									io: 'input'
								}) as typeof inputSchema;
								logger.debug(`Converted Zod 4 schema to JSON schema for tool: ${name}`);
							} else if (this.isZodSchema(toolData.inputSchema)) {
								// If it's a Zod schema, try to convert it to JSON schema using toJSON if available
								let zodSchema = toolData.inputSchema;
								// Try to use toJSON (Zod >=3.20.0) or zod-to-json-schema if available
								if (typeof zodSchema.toJSON === 'function') {
									inputSchema = zodSchema.toJSON();
									logger.debug(`Converted Zod schema to JSON schema using toJSON for tool: ${name}`);
								} else {
									// Try to use zod-to-json-schema if available in the environment
									try {
										const { zodToJsonSchema } = await import('zod-to-json-schema');
										inputSchema = zodToJsonSchema(zodSchema, name) as typeof inputSchema;
										logger.debug(
											`Converted Zod schema to JSON schema using zod-to-json-schema for tool: ${name}`
										);
									} catch (importErr) {
										logger.warn(
											`zod-to-json-schema not available or failed for tool: ${name}, falling back to default empty schema.`
										);
										inputSchema = {
											type: 'object',
											properties: {},
											required: [],
											additionalProperties: false
										};
									}
								}
							} else {
								// Use as-is if it's already JSON schema, with type assertion
								inputSchema = toolData.inputSchema as typeof inputSchema;
								logger.debug(`Using existing JSON schema for tool: ${name}`);
							}
						} catch (schemaError) {
							// Use default if conversion fails
							logger.error(
								`Schema conversion failed for tool ${name}: ${sanitizeErrorMessage(schemaError)}`
							);
							inputSchema = {
								type: 'object',
								properties: {},
								required: [],
								additionalProperties: false
							};
						}
					}

					toolsList.push({
						name,
						description: toolData.description || `Tool: ${name}`,
						inputSchema,
						...(toolData.annotations && { annotations: toolData.annotations })
					});

					logger.debug(`Added tool to list: ${name}`);
				}
			} else {
				logger.debug('_registeredTools is not a valid plain object or is null');
			}

			logger.debug(`Found ${toolsList.length} tools from _registeredTools`);
			return toolsList;
		} catch (error) {
			logger.error(`Error getting tools list: ${sanitizeErrorMessage(error)}`);
			return [];
		}
	}

	/**
	 * Invoke a tool with proper validation, lookup, and execution
	 */
	public async invokeTool(
		name: string,
		args: Record<string, unknown>,
		options: InvokeToolOptions = {}
	): Promise<unknown> {
		try {
			if (!name || typeof name !== 'string') {
				throw new Error('Tool name is required');
			}

			// Never log sensitive arguments; for login show only keys
			const mask = (obj: Record<string, unknown> | undefined) => {
				if (!obj) return obj;
				const SENSITIVE = /pass|secret|token|key|auth|credential/i;
				return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, SENSITIVE.test(k) ? '***' : v]));
			};
			// A collaboration tool carries people's messages and pages, a tool with private arguments a secret such as a
			// gift card's PIN: its arguments and answer are never logged, only their names.
			const privateContent = isCollaborationTool(name) || hasPrivateArguments(name);
			logger.debug(
				`Invoking tool: ${name} with args:`,
				privateContent ? { keys: Object.keys(args || {}) } : mask(args as Record<string, unknown>)
			);

			// Access the MCP server's internal tool execution
			const serverInternal = this as any;
			if (!serverInternal._registeredTools) {
				throw new Error('No registered tools found');
			}

			// Tools are stored as a plain object
			if (!(name in serverInternal._registeredTools)) {
				throw new Error(`Tool '${name}' not found`);
			}

			const tool = serverInternal._registeredTools[name];
			// SDK >= 1.25 keeps the tool function under `handler`, older releases under `callback`
			const fn = typeof tool?.handler === 'function' ? tool.handler : tool?.callback;
			if (typeof fn !== 'function') {
				throw new Error(`Tool '${name}' has no valid callback`);
			}
			if (tool.enabled === false) {
				throw new Error(`Tool '${name}' disabled`);
			}

			// Same steps as the SDK tools/call handler used on stdio: parse the args with the
			// tool schema (defaults, checks), then call handler(args, extra) or handler(extra)
			const extra = {
				signal: options.signal ?? new AbortController().signal,
				sendNotification: async () => undefined,
				sendRequest: async () => {
					throw new Error('sendRequest is not supported on this transport');
				}
			};
			let result: unknown;
			if (tool.inputSchema) {
				let toolArgs: unknown = args || {};
				if (typeof tool.inputSchema.safeParseAsync === 'function') {
					const parsed = await tool.inputSchema.safeParseAsync(toolArgs);
					if (!parsed.success) {
						throw new Error(
							`Input validation error: Invalid arguments for tool ${name}: ${
								parsed.error?.message ?? 'Unknown error'
							}`
						);
					}
					toolArgs = parsed.data;
				}
				result = await fn(toolArgs, extra);
			} else {
				result = await fn(extra);
			}
			let loggedResult: unknown = '(not logged: private content)';
			if (!privateContent) {
				loggedResult = mask(result as Record<string, unknown>);
			}
			logger.debug(`Tool ${name} executed successfully. Result:`, loggedResult);

			return result;
		} catch (error) {
			// A tool that lets the HTTP client's error through would log its request headers, the person's token included;
			// the error of a tool with private content is logged without its message, which can repeat a code or a PIN
			logger.error('Error invoking tool:', toolFailureForLog(name, error));
			throw error;
		}
	}
}

/**
 * Creates and configures the Gauzy MCP Server
 * @param sessionId - Optional session ID for session-aware operations
 */
export function createMcpServer(sessionId?: string) {
	const server = new ExtendedMcpServer(
		{
			name: 'gauzy-mcp-server',
			version
		},
		{
			capabilities: {
				tools: {}
			},
			instructions: SERVER_INSTRUCTIONS
		}
	);

	try {
		// Register all available tools (functions that can be called by the LLM)
		registerAllMcpTools(server, sessionId);

		// A tool called while the server is still signing in waits for that sign-in before it reads who is signed in
		holdToolsForSignIn(server);

		logger.log('Gauzy MCP Server: All tools registered successfully');
	} catch (error) {
		logger.error('Error configuring Gauzy MCP Server', error instanceof Error ? error.stack : String(error));
		throw error;
	}

	return { server, version };
}

/**
 * Creates and configures the Gauzy MCP Server with session manager initialization
 * This is the recommended way to create the server for production use
 */
export async function createMcpServerAsync(sessionId?: string) {
	try {
		// Initialize session manager first
		await sessionManager.initialize();
		logger.log('Session manager initialized successfully');

		// Create server with session support
		return createMcpServer(sessionId);
	} catch (error) {
		logger.error(`Failed to initialize session manager: ${sanitizeErrorMessage(error)}`);
		const e = new Error(`Session manager initialization failed: ${sanitizeErrorMessage(error)}`);
		(e as any).cause = error;
		throw e;
	}
}

/**
 * Creates a standalone MCP server that can be used by external clients like Claude Desktop
 * @deprecated Use createStandaloneMcpServerAsync for proper session support
 */
export function createStandaloneMcpServer() {
	const { server } = createMcpServer();

	logger.log('Standalone MCP Server created for external clients');
	return server;
}

/**
 * Creates a standalone MCP server with proper session initialization
 */
export async function createStandaloneMcpServerAsync() {
	const { server } = await createMcpServerAsync();

	logger.log('Standalone MCP Server created for external clients with session support');
	return server;
}

/**
 * Creates and starts an MCP server with the appropriate transport
 */
export async function createAndStartMcpServer(): Promise<{ server: McpServer; transport: TransportResult }> {
	// Use async version for proper session initialization
	const { server } = await createMcpServerAsync();

	// Create transport based on configuration
	const transport = await TransportFactory.createTransport(server);

	// Connect server to transport
	await TransportFactory.connectServer(server, transport);

	return { server, transport };
}

// Check if this file is being run directly
function isMainModule() {
	try {
		// Use __filename to check if this is the main module
		const url = new URL(__filename);
		const mainModuleUrl = new URL(process.argv[1], 'file://');
		return url.pathname === mainModuleUrl.pathname;
	} catch (error) {
		// Fallback: check if process.argv[1] ends with this filename
		return process.argv[1]?.endsWith('mcp-server') || process.argv[1]?.endsWith('mcp-server.ts');
	}
}

// If this file is run directly, start the server for external MCP clients
if (isMainModule()) {
	let currentTransport: TransportResult | null = null;

	async function main() {
		try {
			logger.log('Starting Gauzy MCP Server for external clients...');

			const { transport } = await createAndStartMcpServer();
			currentTransport = transport;

			logger.log(`✅ Gauzy MCP Server running on ${transport.type} transport - version: ${version}`);

			if (transport.type === 'http' && transport.url) {
				logger.log(`🌐 HTTP transport available at: ${transport.url}`);
				logger.log(`📡 API endpoints:`);
				logger.log(`   - GET  ${transport.url}/health`);
				logger.log(`   - POST ${transport.url}/sse`);
				logger.log(`   - GET  ${transport.url}/sse/events`);
			} else if (transport.type === 'websocket' && transport.url) {
				logger.log(`🔌 WebSocket transport available at: ${transport.url}`);
				logger.log(`   - Subscribe to events: ${transport.url}/sse/events`);
				logger.log(`   - Send requests to: ${transport.url}/sse`);
				logger.log(`   - Use 'wscat' to test: wscat -c ${transport.url}/sse`);
			} else {
				logger.log('📟 Server is ready to accept MCP requests via stdio');
			}

			logger.log('🎯 Server is ready to accept MCP requests from clients like Claude Desktop');
		} catch (error) {
			logger.error('Fatal error starting Gauzy MCP Server', error instanceof Error ? error.stack : String(error));
			process.exit(1);
		}
	}

	// Handle graceful shutdown
	async function shutdown(signal: string) {
		logger.log(`Received ${signal}, shutting down gracefully...`);
		let hasShutdownErrors = false;

		if (currentTransport) {
			try {
				await TransportFactory.shutdownTransport(currentTransport);
				logger.log('Transport shutdown completed successfully');
			} catch (error) {
				logger.error('Error during shutdown:', sanitizeForLogging(error));
				hasShutdownErrors = true;
			}
		}

		const exitCode = hasShutdownErrors ? 1 : 0;
		logger.log(
			`Shutdown ${
				hasShutdownErrors ? 'completed with errors' : 'completed successfully'
			}, exiting with code ${exitCode}`
		);
		process.exit(exitCode);
	}

	process.on('SIGINT', () => shutdown('SIGINT'));
	process.on('SIGTERM', () => shutdown('SIGTERM'));

	main();
}
