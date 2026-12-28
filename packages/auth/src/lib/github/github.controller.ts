import { Controller, Get, Req, Res, UseGuards } from '@nestjs/common';
import { Response, Request } from 'express';
import { FeatureFlag, FeatureFlagEnabledGuard, Public } from '@gauzy/common';
import { FeatureEnum } from '@gauzy/contracts';
import { SocialAuthGuard } from './../social-auth.guard';
import { SocialAuthService } from './../social-auth.service';
import { IIncomingRequest, RequestCtx } from './../request-context.decorator';

@UseGuards(FeatureFlagEnabledGuard, SocialAuthGuard('github'))
@FeatureFlag(FeatureEnum.FEATURE_GITHUB_LOGIN)
@Public()
@Controller('/auth')
export class GithubController {
	constructor(public readonly service: SocialAuthService) {}

	/**
	 * Initiates GitHub login.
	 *
	 * @param req
	 */
	@Get('/github')
	githubLogin(@Req() _req: Request) {
		// This method is empty because AuthGuard('github') initiates the GitHub login
		// The user will be redirected to the GitHub login page by Passport
	}

	/**
	 * GitHub login callback endpoint.
	 *
	 * @param _req - The context of the incoming request.
	 * @param _res - The response object.
	 * @returns The result of the GitHub login callback.
	 */
	@Get('/github/callback')
	async githubLoginCallback(@RequestCtx() context: IIncomingRequest, @Res() _res: Response): Promise<any> {
		const { user } = context;

		// To-DO: Determine the frontend URL based on the request

		const { success, authData } = await this.service.validateOAuthLoginEmail(user.emails);
		return this.service.routeRedirect(success, authData, _res);
	}
}
