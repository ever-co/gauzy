import type { TitleQuery } from './public-title';

/** Only the exact approved revision of an organization editor page can contribute
 * its name. Attachments, version history and bodies are never selected. */
export async function reviewedDocumentTitle(
	sql: TitleQuery,
	tenantId: string,
	organizationId: string,
	documentId: string,
	revision: number
): Promise<string | null> {
	if (!Number.isSafeInteger(revision) || revision < 1) return null;
	const q = (name: string) => sql.q(name);
	const yes = sql.dialect === 'postgres' ? 'true' : '1';
	const no = sql.dialect === 'postgres' ? 'false' : '0';
	const where = [
		'tenantId',
		'organizationId',
		'id',
		'contentRevision',
		'kind',
		'source',
		'visibility',
		'status',
		'reviewStatus',
		'knowledgeStatus'
	].map((column, i) => 'd.' + q(column) + ' = ' + sql.ph(i + 1));
	where.push(
		...[
			'deletedAt',
			'parentId',
			'organizationTeamId',
			'storageKey',
			'storageProvider',
			'externalSource',
			'externalId'
		].map((column) => 'd.' + q(column) + ' IS NULL'),
		'd.' + q('reviewedAt') + ' IS NOT NULL',
		'd.' + q('isActive') + ' = ' + yes,
		'd.' + q('isArchived') + ' = ' + no,
		'd.' + q('searchable') + ' = ' + yes,
		...['document_link', 'document_share'].map(
			(table) =>
				'NOT EXISTS (SELECT 1 FROM ' + q(table) + ' r WHERE r.' + q('documentId') + ' = d.' + q('id') + ')'
		)
	);
	const { rows } = await sql.run(
		'SELECT d.' + q('name') + ' FROM ' + q('document') + ' d WHERE ' + where.join(' AND ') + ' LIMIT 2',
		[
			tenantId,
			organizationId,
			documentId,
			String(revision),
			'PAGE',
			'EDITOR',
			'ORGANIZATION',
			'READY',
			'APPROVED',
			'INDEXED'
		]
	);
	return rows.length === 1 && typeof rows[0]['name'] === 'string' ? rows[0]['name'] : null;
}
