import type { ApiQueryFieldKind, ApiQuerySchema } from '../api/query-schema';

/**
 * The task fields a list may filter by, with their kinds.
 *
 * The columns of the task row the GraphQL task list filters by (`TaskFilter`): the assignment, team and module
 * pivots are not columns, so they are not here either.
 */
const TASK_FIELD_KINDS: Readonly<Record<string, ApiQueryFieldKind>> = {
	id: 'ID',
	number: 'NUMBER',
	prefix: 'STRING',
	title: 'STRING',
	description: 'STRING',
	status: 'STRING',
	priority: 'STRING',
	size: 'STRING',
	issueType: 'STRING',
	estimate: 'NUMBER',
	startDate: 'DATE',
	dueDate: 'DATE',
	resolvedAt: 'DATE',
	public: 'BOOLEAN',
	version: 'STRING',
	isDraft: 'BOOLEAN',
	isScreeningTask: 'BOOLEAN',
	parentId: 'ID',
	projectId: 'ID',
	organizationSprintId: 'ID',
	taskStatusId: 'ID',
	taskSizeId: 'ID',
	taskPriorityId: 'ID',
	taskTypeId: 'ID',
	createdAt: 'DATE',
	updatedAt: 'DATE'
};

const TASK_FIELDS = Object.keys(TASK_FIELD_KINDS);

/**
 * What a task list may be filtered, sorted and selected by through the query protocol.
 *
 * The same fields as the GraphQL task list, whose inputs `schema/task.type.gql` declares by hand; the contract gate
 * holds the two to one list. The task routes do not read this declaration: they answer as they did.
 */
export const taskQuerySchema: ApiQuerySchema = {
	resource: 'task',
	filterable: TASK_FIELDS,
	sortable: [
		'createdAt',
		'updatedAt',
		'number',
		'title',
		'startDate',
		'dueDate',
		'resolvedAt',
		'status',
		'priority',
		'size',
		'issueType',
		'estimate'
	],
	selectable: TASK_FIELDS,
	expandable: [],
	searchable: ['title', 'description'],
	defaultSort: ['-createdAt', '-id'],
	kinds: TASK_FIELD_KINDS,
	graphqlInputsDeclaredIn: 'packages/core/src/lib/tasks/schema/task.type.gql'
};
