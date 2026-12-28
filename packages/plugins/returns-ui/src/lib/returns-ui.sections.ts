import { PermissionsEnum } from '@gauzy/contracts';
import { CLAIMS_PATH, EXCHANGES_PATH, RETURN_REASONS_PATH, RETURNS_LINK } from './returns-ui.constants';

/** A page of the returns desk: its path under the desk's link, its name, and the permission that opens it. */
export interface IReturnsSection {
	key: 'returns' | 'claims' | 'exchanges' | 'reasons';
	path: string;
	titleKey: string;
	permission: PermissionsEnum;
}

export const RETURNS_SECTIONS: readonly IReturnsSection[] = [
	{ key: 'returns', path: '', titleKey: 'RETURNS.TITLE', permission: PermissionsEnum.RETURNS_VIEW },
	{ key: 'claims', path: CLAIMS_PATH, titleKey: 'RETURNS.CLAIMS.TITLE', permission: PermissionsEnum.CLAIMS_VIEW },
	{
		key: 'exchanges',
		path: EXCHANGES_PATH,
		titleKey: 'RETURNS.EXCHANGES.TITLE',
		permission: PermissionsEnum.EXCHANGES_VIEW
	},
	{
		key: 'reasons',
		path: RETURN_REASONS_PATH,
		titleKey: 'RETURNS.REASONS.TITLE',
		permission: PermissionsEnum.RETURNS_VIEW
	}
];

/** The page of the desk that an address is on. A return's own page is under none of the others: it belongs to the list. */
export function sectionAt(url: string): IReturnsSection['key'] {
	const [first] = url.split(/[?#]/)[0].slice(RETURNS_LINK.length).split('/').filter(Boolean);
	return RETURNS_SECTIONS.find((section) => section.path && section.path === first)?.key ?? 'returns';
}
