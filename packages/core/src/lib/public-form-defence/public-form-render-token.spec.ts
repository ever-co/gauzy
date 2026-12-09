import { PublicFormBlockReason } from '@gauzy/contracts';
import { signPurposeToken, TokenPurposeEnum } from '../auth/purpose-token';
import { DEFAULT_PUBLIC_FORM_RENDER_TOKEN } from './public-form-defence.policy';
import { renderTokenRefusal, signPublicFormRenderToken } from './public-form-render-token';

const FORM = 'careers:acme:designer';
const ISSUED_AT = Date.UTC(2026, 10, 2, 9, 0, 0);

describe('renderTokenRefusal', () => {
	const rule = DEFAULT_PUBLIC_FORM_RENDER_TOKEN;
	const token = signPublicFormRenderToken(FORM, ISSUED_AT);

	it('lets a page filled in after the minimum fill time through', () => {
		expect(renderTokenRefusal(token, FORM, rule, ISSUED_AT + 4_000)).toBeNull();
	});

	it('refuses a page submitted faster than the minimum fill time', () => {
		expect(renderTokenRefusal(token, FORM, rule, ISSUED_AT + 1_000)).toBe(PublicFormBlockReason.FILL_TIME);
	});

	it('refuses a page left open longer than the maximum age', () => {
		const late = ISSUED_AT + rule.maxAgeMs + 1;

		expect(renderTokenRefusal(token, FORM, rule, late)).toBe(PublicFormBlockReason.RENDER_TOKEN);
	});

	it('refuses a missing token, a forged one, one of another form and one minted for another purpose', () => {
		const otherForm = signPublicFormRenderToken('careers:acme:engineer', ISSUED_AT);
		const otherPurpose = signPurposeToken(TokenPurposeEnum.APPOINTMENT, { form: FORM, at: ISSUED_AT });
		const forged = signPurposeToken(
			TokenPurposeEnum.PUBLIC_FORM_RENDER,
			{ form: FORM, at: ISSUED_AT },
			{ secret: 'a-secret-the-platform-does-not-hold' }
		);
		const later = ISSUED_AT + 4_000;

		expect(renderTokenRefusal(undefined, FORM, rule, later)).toBe(PublicFormBlockReason.RENDER_TOKEN);
		expect(renderTokenRefusal(otherForm, FORM, rule, later)).toBe(PublicFormBlockReason.RENDER_TOKEN);
		expect(renderTokenRefusal(otherPurpose, FORM, rule, later)).toBe(PublicFormBlockReason.RENDER_TOKEN);
		expect(renderTokenRefusal(forged, FORM, rule, later)).toBe(PublicFormBlockReason.RENDER_TOKEN);
	});
});
