/** Read only the title of a published, unrestricted, top-level article and category in this organization. */
export interface TitleQuery {
	dialect: string;
	q(column: string): string;
	ph(position: number): string;
	run(query: string, params: string[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

export async function publishedTitle(
	sql: TitleQuery,
	tenantId: string,
	organizationId: string,
	articleId: string
): Promise<string | null> {
	const q = (name: string) => sql.q(name);
	const yes = sql.dialect === 'postgres' ? 'true' : '1';
	const no = sql.dialect === 'postgres' ? 'false' : '0';
	const live = (alias: string) =>
		['parentId', 'deletedAt']
			.map((column) => alias + '.' + q(column) + ' IS NULL')
			.concat(alias + '.' + q('isActive') + ' = ' + yes, alias + '.' + q('isArchived') + ' = ' + no)
			.join(' AND ');
	const { rows } = await sql.run(
		`SELECT a.${q('name')} FROM ${q('knowledge_base_article')} a JOIN ${q('knowledge_base')} c ` +
			`ON a.${q('categoryId')} = c.${q('id')} AND a.${q('tenantId')} = c.${q('tenantId')} ` +
			`AND a.${q('organizationId')} = c.${q('organizationId')} WHERE a.${q('tenantId')} = ${sql.ph(1)} ` +
			`AND a.${q('organizationId')} = ${sql.ph(2)} AND a.${q('id')} = ${sql.ph(3)} ` +
			`AND ${live('a')} AND ${live('c')} AND c.${q('privacy')} = ${sql.ph(4)} ` +
			`AND a.${q('privacy')} = ${no} AND a.${q('draft')} = ${no} ` +
			`AND NOT EXISTS (SELECT 1 FROM ${q('knowledge_base_article_project')} p ` +
			`WHERE p.${q('knowledgeBaseArticleId')} = a.${q('id')}) LIMIT 2`,
		[tenantId, organizationId, articleId, 'eye-outline']
	);
	return rows.length === 1 && typeof rows[0]['name'] === 'string' ? rows[0]['name'] : null;
}
