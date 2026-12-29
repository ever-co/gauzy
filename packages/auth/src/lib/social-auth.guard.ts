import { createHmac } from 'node:crypto';
import { ExecutionContext, Injectable, Logger, Type } from '@nestjs/common';
import { AuthGuard, IAuthGuard } from '@nestjs/passport';
import type { Request, Response } from 'express';
import { environment } from '@gauzy/config';
import { OidcTransactionService } from './oidc/oidc-transaction.service';
import { OidcTransactionCookieOptions } from './oidc/oidc.types';

const logger = new Logger('SocialAuthGuard');

let transactions: OidcTransactionService | undefined;

/** Signs the cookies under a key of their own, so none of them is worth anything to another sign-in flow. */
function socialAuthTransactions(): OidcTransactionService {
	if (!transactions) {
		const key = createHmac('sha256', environment.JWT_SECRET).update('gauzy-social-auth-state-v1');
		transactions = new OidcTransactionService({ transactionSecret: key.digest('hex') });
	}
	return transactions;
}

function cookieOf(provider: string): OidcTransactionCookieOptions {
	return {
		name: `gauzy_social_auth_${provider}`,
		secure: /^https:\/\//i.test(environment.baseUrl),
		// A proxy may serve the API under a prefix, where the default `/api/auth` would never match
		path: '/'
	};
}

/** Whether Passport would finish a sign-in with this request: it looks for a code, whatever the route. */
function bringsCode(request: Request): boolean {
	return Boolean(request.query?.['code'] || request.body?.['code']);
}

/**
 * `AuthGuard(provider)` for the browser sign-ins whose Passport strategy sends no `state` of its own.
 *
 * With `SOCIAL_AUTH_STATE_CHECK=true`, a sign-in only completes in the browser that started it: the start sets a signed
 * cookie and sends its random value as `state`, and a callback that does not bring both back signs nobody in. Off (the
 * default), it is `AuthGuard(provider)` and nothing else.
 *
 * Auth0 and Twitter keep the plain guard: their strategies already tie the callback to the API session.
 *
 * @param provider - The name of the Passport strategy.
 */
export function SocialAuthGuard(provider: string): Type<IAuthGuard> {
	@Injectable()
	class SocialAuthStateGuard extends AuthGuard(provider) {
		override canActivate(context: ExecutionContext): ReturnType<IAuthGuard['canActivate']> {
			const isCallback = environment.socialAuthStateCheck && bringsCode(this.getRequest(context));
			if (!isCallback) {
				return super.canActivate(context);
			}
			return this.completeSignIn(context);
		}

		override async getAuthenticateOptions(context: ExecutionContext) {
			const isStart = environment.socialAuthStateCheck && !bringsCode(this.getRequest(context));
			if (!isStart) {
				return undefined;
			}
			const response: Response = context.switchToHttp().getResponse();
			const { state } = await socialAuthTransactions().begin(response, cookieOf(provider), {
				issuer: provider,
				mode: 'social'
			});
			return { state };
		}

		async completeSignIn(context: ExecutionContext): Promise<boolean> {
			const request: Request & { user?: unknown } = this.getRequest(context);
			const response: Response = context.switchToHttp().getResponse();
			const state = request.query?.['state'] as string;

			try {
				await socialAuthTransactions().complete(request, response, cookieOf(provider), state);
			} catch (error) {
				logger.warn(`Sign-in with ${provider} refused: ${error?.message}`);
				// The callback then answers as for a provider account that matches nobody: back to the web app
				request.user = { emails: [] };
				return true;
			}
			return (await super.canActivate(context)) as boolean;
		}
	}

	return SocialAuthStateGuard;
}
