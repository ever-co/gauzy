import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { EntityMetadata } from 'typeorm';
import { RequestContext } from '../context/request-context';
import {
	CALLER_REFUSED_COLUMNS,
	COMMENT_TEXT_COLUMNS,
	EMPLOYEE_MONEY_COLUMNS,
	EMPLOYEE_MONEY_READER_PERMISSIONS,
	RATE_EDITOR_COLUMNS,
	RATE_EDITOR_PERMISSION
} from './caller-restricted-columns.config';
import { readsEveryPlan } from './daily-plan-readers.helper';
import { assertSensitiveRelationsAllowed } from './sensitive-relations.helper';
import { relationPathsOf } from './unowned-row-relations.helper';

enum ColumnRestriction {
	REFUSED = 'REFUSED',
	RATE_EDITORS_ONLY = 'RATE_EDITORS_ONLY',
	EMPLOYEE_MONEY_READERS_ONLY = 'EMPLOYEE_MONEY_READERS_ONLY',
	COMMENT_ROUTES_ONLY = 'COMMENT_ROUTES_ONLY'
}

interface RestrictedColumnUse {
	readonly path: string;
	readonly restriction: ColumnRestriction;
}

export interface CallerColumnCheckOptions {
	/**
	 * Set by reads whose argument is a bare `where`: the generic `count` routes hand the whole query string to
	 * `countBy`, so the query itself is what the caller filtered on.
	 */
	readonly queryIsWhere?: boolean;
}

const CALLER_FIND_OPTION_KEYS = ['where', 'order', 'select', 'findInput'] as const;

const LEGACY_DATA_PARAMETER = 'data';

const MAX_DEPTH = 12;

const PATH_SEPARATOR = '.';

const OPERATOR_PREFIX = '$';

const DAILY_PLANS = 'dailyPlans';

/** The text of a comment a read starts from, or of one in its thread, which is on the same record. */
const TEXT_IN_OWN_THREAD = /^(?:(?:parent|replies)\.)*comment$/;

/** Anything of a daily plan reached through a relation, but its id: that one only tells of a plan the caller names. */
const DAILY_PLAN_CONTENT = /(?:^|\.)dailyPlans\.(?!id(?:\.|$))/;

/** The operators that leave a condition on the plans as it was written. The others may turn it around. */
const GROUPING_OPERATORS = ['$and', '$or'];

/** The operators both conditions of a plan stay on one joined row with. One on the whole list of plans is none. */
const SAME_PLAN_OPERATORS = [...GROUPING_OPERATORS, '$not'];

/**
 * Refuses a read whose caller-supplied `where`, `order` or `select` names a restricted column, at any depth through
 * relations: a credential column for every caller, a rate column for anyone without the right that sets rates, an
 * employee money column for anyone who does not see every employee's money. The text of a comment is refused to every
 * caller in a filter or a sort of other records. A filter or a sort through a relation that
 * may be loaded only with a permission takes that permission too: the rows it keeps tell what the relation holds. One
 * through the daily plans, which are loaded without those of other people, is for a caller who reads every plan, or a
 * filter that names the caller's own employee beside what it asks of a plan.
 *
 * Only what the caller sent counts. A restricted column in the read is refused when the current request's own
 * find options name it too, and so is a relation, so the lookups services build themselves (sign-in by code, token and invite checks,
 * login by hash) run unchanged, and so does any read made while no request is in progress.
 *
 * @param metadata The metadata of the entity the read starts from.
 * @param read The find options about to be issued (`where`, `order` and `select` are inspected).
 * @param options See {@link CallerColumnCheckOptions}.
 * @throws BadRequestException when the caller names a credential column, or filters or sorts other records by the text of
 * a comment.
 * @throws ForbiddenException when the caller names a rate column without the right that sets rates, or an employee
 * money column without a right that sees every employee's money, or a relation without the permission to load it.
 */
export function assertCallerColumnsAllowed(
	metadata: EntityMetadata | undefined,
	read: unknown,
	options: CallerColumnCheckOptions = {}
): void {
	if (!metadata || !isObject(read)) {
		return;
	}

	const callerPaths = callerSuppliedPaths(options);
	if (callerPaths.length === 0) {
		return;
	}

	const uses: RestrictedColumnUse[] = [];
	visitNode(metadata, read.where, [], uses, 0);
	visitNode(metadata, read.order, [], uses, 0);
	const selected: RestrictedColumnUse[] = [];
	visitNode(metadata, read.select, [], selected, 0);
	uses.push(...selected.filter((use: RestrictedColumnUse) => !isAnsweredSelect(use)));

	for (const use of uses) {
		const namedByCaller = callerPaths.some((callerPath: string) => pathsOverlap(use.path, callerPath));
		if (namedByCaller) {
			assertUseAllowed(use);
		}
	}

	assertCallerRelationsAllowed(metadata, read, callerPaths);
}

/** A `select` is left out: neither ORM loads a relation for it, and it changes neither the rows nor their order. */
function assertCallerRelationsAllowed(
	metadata: EntityMetadata,
	read: Record<string, unknown>,
	callerPaths: string[]
): void {
	const callerRelationPaths = [...new Set(callerPaths.flatMap(leadingPathsOf))];
	const readPaths = relationPathsOf(metadata, [read.where, read.order]);
	const namedByCaller = readPaths.filter((readPath: string) =>
		callerRelationPaths.some((callerPath: string) => pathsOverlap(readPath, callerPath))
	);
	assertSensitiveRelationsAllowed(metadata, namedByCaller);
	assertDailyPlanConditionsAllowed(read, namedByCaller, callerPaths);
}

function assertDailyPlanConditionsAllowed(
	read: Record<string, unknown>,
	readPaths: string[],
	callerPaths: string[]
): void {
	const reachesPlans = readPaths.some((readPath: string) => splitPath(readPath).includes(DAILY_PLANS));
	const namesTheirContent = callerPaths.some((callerPath: string) => DAILY_PLAN_CONTENT.test(callerPath));
	if (!reachesPlans || !namesTheirContent || readsEveryPlan()) {
		return;
	}

	const sortsByPlans = namesPlanContent(read.order);
	if (sortsByPlans || !filtersOnlyPlansOf(RequestContext.currentEmployeeId(), read.where)) {
		throw new ForbiddenException(
			"Filtering or sorting through 'dailyPlans' requires the right to read every daily plan. To filter by your own plans, add your own employeeId to the filter, inside 'dailyPlans'. The daily plan routes answer the plans you may read."
		);
	}
}

function namesPlanContent(condition: unknown): boolean {
	const paths = new Set<string>();
	collectPaths(condition, [], paths, 0);
	return [...paths].some((path: string) => DAILY_PLAN_CONTENT.test(path));
}

/**
 * Whether every condition on what a plan holds also names the employee, in the same object: both ORMs then check the two on
 * one joined plan. Anywhere else, one plan could meet the first and another plan the second.
 */
function filtersOnlyPlansOf(employeeId: string | null, condition: unknown): boolean {
	if (!namesPlanContent(condition)) {
		return true;
	}
	if (!employeeId) {
		return false;
	}
	if (Array.isArray(condition)) {
		return condition.every((alternative: unknown) => filtersOnlyPlansOf(employeeId, alternative));
	}
	return Object.entries(condition).every(([key, value]) => entryFiltersOnlyPlansOf(employeeId, key, value));
}

function entryFiltersOnlyPlansOf(employeeId: string, key: string, value: unknown): boolean {
	if (!namesPlanContent({ [key]: value })) {
		return true;
	}
	if (key === DAILY_PLANS) {
		const alternatives = Array.isArray(value) ? value : [value];
		return alternatives.every((plan: unknown) => isConditionOnPlanOf(employeeId, plan));
	}

	const isJoinedKey = splitPath(key).includes(DAILY_PLANS);
	const mayTurnAround = key.startsWith(OPERATOR_PREFIX) && !GROUPING_OPERATORS.includes(key);
	if (isJoinedKey || mayTurnAround) {
		return false;
	}
	return filtersOnlyPlansOf(employeeId, value);
}

function isConditionOnPlanOf(employeeId: string, plan: unknown): boolean {
	if (!namesPlanContent({ [DAILY_PLANS]: plan })) {
		return true;
	}
	if (!isObject(plan)) {
		return false;
	}

	const operators = Object.keys(plan).filter((key: string) => key.startsWith(OPERATOR_PREFIX));
	const staysOnOnePlan = operators.every((operator: string) => SAME_PLAN_OPERATORS.includes(operator));
	return namesEmployee(plan, employeeId) && staysOnOnePlan && filtersOnlyPlansOf(employeeId, plan);
}

function namesEmployee(plan: Record<string, unknown>, employeeId: string): boolean {
	if (plan.employeeId === employeeId) {
		return true;
	}
	return isObject(plan.employee) && plan.employee.id === employeeId;
}

/** `user.role.name` leads through `user` and `user.role`, whether it was sent nested or as one key. */
function leadingPathsOf(path: string): string[] {
	const segments = splitPath(path);
	return segments.map((_segment: string, index: number) => segments.slice(0, index + 1).join(PATH_SEPARATOR));
}

function assertUseAllowed(use: RestrictedColumnUse): void {
	if (use.restriction === ColumnRestriction.REFUSED) {
		throw new BadRequestException(`'${use.path}' cannot be used to filter, sort or select records.`);
	}

	if (use.restriction === ColumnRestriction.COMMENT_ROUTES_ONLY) {
		assertFiltersCommentsThemselves(use);
		return;
	}

	if (use.restriction === ColumnRestriction.EMPLOYEE_MONEY_READERS_ONLY) {
		assertReadsEveryEmployeeMoney(use);
		return;
	}

	const editsRates = RequestContext.hasPermission(RATE_EDITOR_PERMISSION);
	if (!editsRates) {
		throw new ForbiddenException(
			`Filtering, sorting or selecting on '${use.path}' requires ${RATE_EDITOR_PERMISSION}.`
		);
	}
}

function assertFiltersCommentsThemselves(use: RestrictedColumnUse): void {
	if (!TEXT_IN_OWN_THREAD.test(use.path)) {
		throw new BadRequestException(
			`'${use.path}' cannot be used to filter or sort other records. The comment routes answer the comments you may read, and filter them by their text.`
		);
	}
}

/** A select the answer already holds to what the caller may read. The comments loaded by a record are, one by one. */
function isAnsweredSelect(use: RestrictedColumnUse): boolean {
	return use.restriction === ColumnRestriction.COMMENT_ROUTES_ONLY || isOwnRecordsMoneySelect(use);
}

/**
 * A select of an employee's money columns on a read that starts from the employee (`GET /employee?select[...]`) is
 * left to the answer: each record keeps them only when it is the caller's own or the caller sees every employee's
 * money (the employee routes and `EmployeeMoneyInterceptor`). Through a relation, where the answer may not tell the
 * employee apart from the record that reached it, the select is refused like a filter or a sort.
 */
function isOwnRecordsMoneySelect(use: RestrictedColumnUse): boolean {
	const onReadRoot = !use.path.includes(PATH_SEPARATOR);
	return use.restriction === ColumnRestriction.EMPLOYEE_MONEY_READERS_ONLY && onReadRoot;
}

function assertReadsEveryEmployeeMoney(use: RestrictedColumnUse): void {
	const readsEveryEmployeeMoney = RequestContext.hasAnyPermission([...EMPLOYEE_MONEY_READER_PERMISSIONS]);
	if (!readsEveryEmployeeMoney) {
		throw new ForbiddenException(
			`Filtering, sorting or selecting on '${use.path}' requires ${EMPLOYEE_MONEY_READER_PERMISSIONS.join(' or ')}.`
		);
	}
}

/**
 * Whether a restricted column reached by the read is the one the caller named. The caller's options may be mounted
 * under a relation by the route (`{ employee: where }`) or taken from below one, so either path may end the other.
 */
function pathsOverlap(readPath: string, callerPath: string): boolean {
	const samePath = readPath === callerPath;
	const callerMountedBelow = readPath.endsWith(PATH_SEPARATOR + callerPath);
	const callerTakenFromBelow = callerPath.endsWith(PATH_SEPARATOR + readPath);
	return samePath || callerMountedBelow || callerTakenFromBelow;
}

function visitNode(
	metadata: EntityMetadata,
	node: unknown,
	path: string[],
	uses: RestrictedColumnUse[],
	depth: number
): void {
	// Nothing below this depth is checked, so the read is refused rather than run unchecked
	if (depth > MAX_DEPTH) {
		throw new BadRequestException('The filter, sort or select is nested too deeply.');
	}

	if (Array.isArray(node)) {
		for (const item of node) {
			visitItem(metadata, item, path, uses, depth + 1);
		}
		return;
	}

	if (!isObject(node)) {
		return;
	}

	for (const [key, value] of Object.entries(node)) {
		visitSegments(metadata, splitPath(key), value, path, uses, depth + 1);
	}
}

/** An array holds conditions (`where: [a, b]`) or, in the legacy `select` form, property paths. */
function visitItem(
	metadata: EntityMetadata,
	item: unknown,
	path: string[],
	uses: RestrictedColumnUse[],
	depth: number
): void {
	if (typeof item === 'string') {
		visitSegments(metadata, splitPath(item), true, path, uses, depth);
		return;
	}
	visitNode(metadata, item, path, uses, depth);
}

function visitSegments(
	metadata: EntityMetadata,
	segments: string[],
	value: unknown,
	path: string[],
	uses: RestrictedColumnUse[],
	depth: number
): void {
	const [segment, ...rest] = segments;
	if (segment === undefined) {
		return;
	}

	if (segment.startsWith(OPERATOR_PREFIX)) {
		visitNode(metadata, value, path, uses, depth);
		return;
	}

	const nextPath = [...path, segment];
	const relation = metadata.findRelationWithPropertyPath?.(segment);
	const target = relation?.inverseEntityMetadata;

	if (target) {
		visitRelation(target, rest, value, nextPath, uses, depth);
		return;
	}

	const isEmbedded = !!metadata.findEmbeddedWithPropertyPath?.(segment);
	if (isEmbedded) {
		visitEmbedded(metadata, [segment, ...rest], value, path, uses, depth);
		return;
	}

	const restriction = restrictionOf(metadata.name, segment);
	if (restriction) {
		uses.push({ path: nextPath.join(PATH_SEPARATOR), restriction });
	}
}

/**
 * An embedded object, such as the `customFields` a plugin adds its own to. It is no row of its own: its properties are
 * those of the entity, under their whole property path (`customFields.repository`).
 */
function visitEmbedded(
	metadata: EntityMetadata,
	[embeddedPath, property, ...rest]: string[],
	value: unknown,
	path: string[],
	uses: RestrictedColumnUse[],
	depth: number
): void {
	if (depth > MAX_DEPTH) {
		throw new BadRequestException('The filter, sort or select is nested too deeply.');
	}

	if (property?.startsWith(OPERATOR_PREFIX)) {
		visitEmbedded(metadata, [embeddedPath], value, path, uses, depth + 1);
		return;
	}

	if (property !== undefined) {
		visitSegments(metadata, [embeddedPath + PATH_SEPARATOR + property, ...rest], value, path, uses, depth);
		return;
	}

	if (Array.isArray(value)) {
		for (const item of value) {
			visitEmbedded(metadata, [embeddedPath], item, path, uses, depth + 1);
		}
		return;
	}

	if (!isObject(value)) {
		return;
	}

	for (const [key, inner] of Object.entries(value)) {
		visitEmbedded(metadata, [embeddedPath, ...splitPath(key)], inner, path, uses, depth + 1);
	}
}

function visitRelation(
	target: EntityMetadata,
	rest: string[],
	value: unknown,
	path: string[],
	uses: RestrictedColumnUse[],
	depth: number
): void {
	if (rest.length > 0) {
		visitSegments(target, rest, value, path, uses, depth);
		return;
	}
	visitNode(target, value, path, uses, depth);
}

function restrictionOf(entityName: string, column: string): ColumnRestriction | null {
	const refused = columnsOf(CALLER_REFUSED_COLUMNS, entityName).includes(column);
	if (refused) {
		return ColumnRestriction.REFUSED;
	}

	const rateEditorsOnly = columnsOf(RATE_EDITOR_COLUMNS, entityName).includes(column);
	if (rateEditorsOnly) {
		return ColumnRestriction.RATE_EDITORS_ONLY;
	}

	const employeeMoney = columnsOf(EMPLOYEE_MONEY_COLUMNS, entityName).includes(column);
	if (employeeMoney) {
		return ColumnRestriction.EMPLOYEE_MONEY_READERS_ONLY;
	}

	const commentText = columnsOf(COMMENT_TEXT_COLUMNS, entityName).includes(column);
	if (commentText) {
		return ColumnRestriction.COMMENT_ROUTES_ONLY;
	}

	return null;
}

function columnsOf(table: Readonly<Record<string, readonly string[]>>, entityName: string): readonly string[] {
	const declared = Object.hasOwn(table, entityName);
	if (!declared) {
		return [];
	}
	return table[entityName];
}

/**
 * Every property path the current request names in its find options: `where`, `order`, `select` and the legacy
 * `findInput`, from the query string and the body, and inside the legacy `data` JSON parameter.
 */
function callerSuppliedPaths(options: CallerColumnCheckOptions): string[] {
	const request = RequestContext.currentRequest();
	if (!request) {
		return [];
	}

	const trees: unknown[] = [];
	for (const source of [request.query, request.body]) {
		trees.push(...findOptionTreesOf(source), ...findOptionTreesOf(legacyDataOf(source)));
	}

	if (options.queryIsWhere) {
		trees.push(request.query);
	}

	const paths = new Set<string>();
	for (const tree of trees) {
		collectPaths(tree, [], paths, 0);
	}
	return [...paths];
}

function findOptionTreesOf(source: unknown): unknown[] {
	if (!isObject(source)) {
		return [];
	}
	const trees: unknown[] = [];
	for (const key of CALLER_FIND_OPTION_KEYS) {
		trees.push(source[key]);
	}
	return trees;
}

function legacyDataOf(source: unknown): unknown {
	if (!isObject(source)) {
		return undefined;
	}

	const data = source[LEGACY_DATA_PARAMETER];
	if (typeof data !== 'string') {
		return data;
	}

	try {
		return JSON.parse(data);
	} catch {
		return undefined;
	}
}

function collectPaths(node: unknown, path: string[], paths: Set<string>, depth: number): void {
	// A caller's options deeper than the check can follow would name nothing, and the read would run unchecked
	if (depth > MAX_DEPTH) {
		throw new BadRequestException('The filter, sort or select is nested too deeply.');
	}

	if (Array.isArray(node)) {
		for (const item of node) {
			collectItemPaths(item, path, paths, depth + 1);
		}
		return;
	}

	if (!isObject(node)) {
		return;
	}

	for (const [key, value] of Object.entries(node)) {
		const nextPath = [...path, ...withoutOperators(splitPath(key))];
		addPath(nextPath, paths);
		collectPaths(value, nextPath, paths, depth + 1);
	}
}

function collectItemPaths(item: unknown, path: string[], paths: Set<string>, depth: number): void {
	if (typeof item === 'string') {
		const itemPath = [...path, ...withoutOperators(splitPath(item))];
		addPath(itemPath, paths);
		return;
	}
	collectPaths(item, path, paths, depth);
}

function addPath(path: string[], paths: Set<string>): void {
	if (path.length > 0) {
		paths.add(path.join(PATH_SEPARATOR));
	}
}

function withoutOperators(segments: string[]): string[] {
	return segments.filter((segment: string) => !segment.startsWith(OPERATOR_PREFIX));
}

function splitPath(key: string): string[] {
	return key.split(PATH_SEPARATOR).filter((segment: string) => segment.length > 0);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}
