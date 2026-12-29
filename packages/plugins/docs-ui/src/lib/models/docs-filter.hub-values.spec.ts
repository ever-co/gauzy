/**
 * `@gauzy/ui-core/i18n` is a barrel over the whole app i18n module; the filter bar only
 * needs `TranslationBaseComponent` to exist so the class can be constructed directly.
 */
jest.mock('@gauzy/ui-core/i18n', () => ({ TranslationBaseComponent: class {} }));

import { DocsFilterBarComponent } from '../components/filter-bar/docs-filter-bar.component';
import { parseDocsFilterFromParams } from './docs-filter.model';

const KINDS = ['FOLDER', 'PAGE', 'FILE'];
const SOURCES = ['UPLOAD', 'EDITOR', 'CHAT', 'EMAIL', 'INTEGRATION', 'SYSTEM', 'IMPORT'];

/** The kind and the source the drive adds to the contracts: the list refuses both, so no filter offers them. */
describe('the kind and source filters of Documents', () => {
	it('offer the kinds and sources of before while no facets have loaded', () => {
		const bar = new DocsFilterBarComponent({} as never);

		expect(bar.kindBuckets.map((bucket) => bucket.value)).toEqual(KINDS);
		expect(bar.sourceBuckets.map((bucket) => bucket.value)).toEqual(SOURCES);
	});

	it('restore the kinds and sources of before from a link, and drop the others', () => {
		const state = parseDocsFilterFromParams({
			kind: [...KINDS, 'LINK'].join(','),
			source: [...SOURCES, 'GUEST'].join(',')
		});

		expect(state.kind).toEqual(KINDS);
		expect(state.source).toEqual(SOURCES);
	});
});
