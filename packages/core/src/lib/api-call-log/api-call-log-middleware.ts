import { HttpStatus, Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';
import * as jwt from 'jsonwebtoken';
import { ID } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { ApiCallLogService } from './api-call-log.service';
import { ApiCallLog } from './api-call-log.entity';
import { resolveApiCallLogEnabled } from './api-call-log.settings';

@Injectable()
export class ApiCallLogMiddleware implements NestMiddleware {
	private readonly logger = new Logger(ApiCallLogMiddleware.name);

	/** `API_CALL_LOG_ENABLED` (default on); off, the middleware passes every call through untouched. */
	private readonly enabled = resolveApiCallLogEnabled(process.env);

	constructor(private readonly apiCallLogService: ApiCallLogService) {}

	/**
	 * Middleware for logging API requests and responses to the database.
	 * This middleware generates a unique `correlationId` for each request
	 * and captures key details about the incoming request and outgoing response.
	 *
	 * @param req The incoming HTTP request object.
	 * @param res The outgoing HTTP response object.
	 * @param next The next middleware function in the request-response cycle.
	 */
	async use(req: Request, res: Response, next: NextFunction): Promise<void> {
		if (!this.enabled) {
			return next();
		}

		let responseBody = '';
		const startTime = Date.now(); // Capture request start time

		// Generate a unique correlation ID if not provided
		const correlationId = RequestContext.getContextId() ?? uuidv4();
		this.logger.debug(`Logging API call with correlation ID: ${correlationId}`);

		// Retrieve the organization ID and tenant ID from request headers
		const organizationId = (req.headers['organization-id'] as ID) || null;
		const tenantId = (req.headers['tenant-id'] as ID) || null;

		// Get user ID from request context or JWT token
		let userId = RequestContext.currentUserId();

		try {
			// Get the authorization header
			const authHeader = req.headers['authorization'];

			// Initialize token variable
			let token: string | undefined;

			// Check if the authorization header exists
			if (authHeader) {
				// Use a regular expression to extract the token
				const bearerTokenMatch = authHeader.match(/^Bearer\s+(.+)$/i);

				if (bearerTokenMatch && bearerTokenMatch[1]) {
					token = bearerTokenMatch[1];
				}
			}

			// Decode the JWT token and retrieve the user ID
			if (!userId && token) {
				const jwtPayload: string | jwt.JwtPayload = jwt.decode(token);
				userId = typeof jwtPayload === 'object' ? jwtPayload['sub'] || jwtPayload['id'] : null;
			}
		} catch (error) {
			this.logger.error('Failed to decode JWT token or retrieve user ID', error.stack);
		}

		// Redact sensitive data from request headers and body.
		//
		// Express 5 (body-parser 2) leaves `req.body` undefined when no body parser consumed the request:
		// multipart uploads such as POST /timesheet/screenshot (multer only runs later, inside the route
		// interceptor) and body-less calls such as DELETE /timesheet/time-slot. Express 4 always set it
		// to `{}`. The `requestBody` column is NOT NULL, so without the fallback every such call failed
		// to be logged ("null value in column requestBody ... violates not-null constraint").
		const requestHeaders = this.redactSensitiveData(req.headers, [
			'authorization',
			'Authorization',
			'token',
			'cookie',
			// A cart's guest-access token (`GET /carts/by-token`); Node hands header names over lower-cased.
			'x-cart-token'
		]);
		const requestBody = this.redactSensitiveData(req.body ?? {}, ['password', 'hash', 'token']);

		// Capture the original end method of the response object to log the response body
		const originalEnd = res.end;
		res.end = (chunk: any, encoding?: any, callback?: any) => {
			if (chunk && (typeof chunk === 'string' || Buffer.isBuffer(chunk) || chunk instanceof Uint8Array)) {
				// Convert chunk to a string if it's a Buffer
				let chunkContent = typeof chunk === 'string' ? chunk : chunk.toString('utf-8');

				// Try to parse the chunk string as JSON, fallback to a string if it's not JSON
				try {
					responseBody = JSON.parse(chunkContent); // Store as object if JSON
				} catch (error) {
					responseBody = chunkContent; // If not JSON, store as string
				}
			}
			return originalEnd.call(res, chunk, encoding, callback); // Call original res.end with the arguments
		};

		// Listen for the 'finish' event to log the API call after the response is completed
		res.on('finish', async () => {
			// Redact sensitive data from response body
			responseBody = this.redactSensitiveData(responseBody, ['password']);

			// This runs before any guard or rate limit, so a call nobody signed in for is recorded too. Its body is
			// whatever an anonymous caller chose to send, up to the body limit, and is not kept once it was refused.
			const isAnonymous = !req['user'];
			const isRefused = res.statusCode >= HttpStatus.BAD_REQUEST;
			const bodiesLogged = !(isAnonymous && isRefused);

			const entity = new ApiCallLog({
				correlationId,
				organizationId,
				tenantId,
				method: req.method,
				url: req.originalUrl,
				protocol: req.protocol || null,
				ipAddress: req.ip || null,
				origin: req.headers['origin'] || null,
				userAgent: req.headers['user-agent'] || '',
				requestHeaders,
				requestBody: bodiesLogged ? requestBody : {},
				statusCode: res.statusCode,
				responseBody: (bodiesLogged && responseBody) || {},
				bodiesLogged,
				requestTime: new Date(startTime),
				responseTime: new Date(),
				userId: userId || null
			});

			// Only when debug lines are printed (LOG_LEVEL, not NODE_ENV): the bodies are not serialized on every
			// tracked call otherwise.
			if (Logger.isLevelEnabled('debug')) {
				this.logger.debug(`ApiCallLogMiddleware: logging API call entity: ${JSON.stringify(entity)}`);
			}

			try {
				// Asynchronously log the API call to the database
				await this.store(entity);
			} catch (error) {
				this.logger.error('Failed to log API call', error.stack);
			}
		});

		next(); // Pass control to the next middleware
	}

	/**
	 * Stores the call. Its organization is whatever the caller's header says, so a row refused with it (another
	 * organization than the caller's, or one that does not exist) is stored without: a header must not keep a call
	 * out of the log. The header itself stays in the row's request headers.
	 *
	 * @param entity - The call to store.
	 */
	private async store(entity: ApiCallLog): Promise<void> {
		try {
			await this.apiCallLogService.create(entity);
		} catch (error) {
			if (!entity.organizationId) {
				throw error;
			}
			await this.apiCallLogService.create(new ApiCallLog({ ...entity, organizationId: null }));
		}
	}

	/**
	 * Redacts sensitive fields like passwords and tokens from request data.
	 * This function removes or masks sensitive data from headers and body before logging.
	 *
	 * @param {any} data - The data object to clean (headers or body).
	 * @param {string[]} sensitiveFields - The list of sensitive fields to redact.
	 * @returns {any} - The cleaned data object.
	 */
	redactSensitiveData(data: any, sensitiveFields: string[] = ['password', 'Authorization', 'token']): any {
		// If data is not an object or array, return it as-is
		if (typeof data !== 'object' || data === null) {
			return data;
		}

		// If data is an array, process each element
		if (Array.isArray(data)) {
			return data.map((item) => this.redactSensitiveData(item, sensitiveFields));
		}

		// If data is an object, create a shallow copy to avoid mutating the original
		const cleanedData = { ...data };

		// Iterate through the object's keys and redact sensitive fields
		for (const key of Object.keys(cleanedData)) {
			if (sensitiveFields.includes(key)) {
				// Redact the sensitive field
				cleanedData[key] = '[REDACTED]';
			} else if (typeof cleanedData[key] === 'object' && cleanedData[key] !== null) {
				// Recursively process nested objects and arrays
				cleanedData[key] = this.redactSensitiveData(cleanedData[key], sensitiveFields);
			}
		}

		return cleanedData;
	}
}
