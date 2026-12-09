import { IPublicFormRenderTokenPolicy, PublicFormBlockReason } from '@gauzy/contracts';
import { signPurposeToken, TokenPurposeEnum, verifyPurposeToken } from '../auth/purpose-token';

/** The claims of a render token: the form and the time its page was rendered, in milliseconds. */
interface RenderTokenClaims {
	readonly form: string;
	readonly at: number;
}

/**
 * A render token for a form's page, signed with the platform's token secret.
 *
 * @param formKey The form the page renders.
 * @param now The time the page is rendered.
 */
export function signPublicFormRenderToken(formKey: string, now: number): string {
	return signPurposeToken(TokenPurposeEnum.PUBLIC_FORM_RENDER, { form: formKey, at: now });
}

/** The time a render token of this form was issued at, or `null` when it is no such token. */
function issueTimeOf(token: string | null | undefined, formKey: string): number | null {
	let claims: RenderTokenClaims;

	try {
		claims = verifyPurposeToken<RenderTokenClaims>(token, TokenPurposeEnum.PUBLIC_FORM_RENDER, {
			requiredClaims: ['form']
		});
	} catch {
		return null;
	}

	const sameForm = claims.form === formKey;
	const hasTime = Number.isFinite(claims.at);

	if (sameForm && hasTime) {
		return claims.at;
	}

	return null;
}

/**
 * Why a submission's render token refuses it, or `null` when the token lets it through.
 *
 * @param token The token the page carried.
 * @param formKey The form submitted.
 * @param rule The minimum fill time and the maximum age.
 * @param now The time of the submission.
 */
export function renderTokenRefusal(
	token: string | null | undefined,
	formKey: string,
	rule: Required<IPublicFormRenderTokenPolicy>,
	now: number
): PublicFormBlockReason | null {
	const issuedAt = issueTimeOf(token, formKey);

	if (issuedAt === null) {
		return PublicFormBlockReason.RENDER_TOKEN;
	}

	const age = now - issuedAt;

	if (age > rule.maxAgeMs) {
		return PublicFormBlockReason.RENDER_TOKEN;
	}

	if (age < rule.minimumFillMs) {
		return PublicFormBlockReason.FILL_TIME;
	}

	return null;
}
