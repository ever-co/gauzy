/**
 * The two features the plugin contributes beside `FEATURE_CHAT`: off by default, and the same rows the core feature
 * catalogue writes on a fresh installation.
 */
import { CHAT_ADMINISTRATION_FEATURE_ROWS, CHAT_FEATURE_CONTRIBUTIONS } from './chat.features';

type Catalogue = typeof import('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const { COMMERCE_CATALOGUE } = jest.requireActual<Catalogue>('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const CODES = ['FEATURE_CHAT_ADMINISTRATION', 'FEATURE_TEAMS_COLLABORATION_CLIENTS'];

describe('the chat feature contributions', () => {
	it('are the two codes, each off until a tenant switches it on', () => {
		expect(CHAT_FEATURE_CONTRIBUTIONS.map((feature) => [feature.code, feature.defaultEnabled])).toEqual(
			CODES.map((code) => [code, false])
		);
	});

	it('put chat administration on top of chat', () => {
		expect(CHAT_FEATURE_CONTRIBUTIONS.map((feature) => feature.dependsOn)).toEqual([['FEATURE_CHAT'], []]);
	});

	it('are the rows the core feature catalogue holds, off by default there too', () => {
		expect(CHAT_ADMINISTRATION_FEATURE_ROWS.map((row) => row.code)).toEqual(CODES);
		for (const row of CHAT_ADMINISTRATION_FEATURE_ROWS) {
			const entry = COMMERCE_CATALOGUE.find((feature) => feature.code === row.code);
			expect(entry).toEqual({ ...row, defaultEnabled: false });
		}
	});
});
