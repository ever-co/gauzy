#!/usr/bin/env node
/**
 * Gate: every MCP tool calls a REST route the API serves, and no tool reaches the database.
 *
 * A tool acts as the signed-in user through the platform's REST routes, so the route's permissions and feature code
 * apply to each call. This check reads the tool sources of `packages/mcp-server/src/lib/tools` and, for each tool, the
 * routes it calls:
 *
 *   - a tool registered with `registerReadTool` or `registerWriteTool`, or declared with `declareToolMetadata`, states
 *     its group, route, reads and permissions in an object literal next to its registration;
 *   - a tool registered before those conventions (`registerTool`, `registerNoArgsTool`, `registerCollaborationTool`)
 *     is read for the `apiClient` calls made inside its registration and inside the functions of its file it calls.
 *
 * The routes come from the OpenAPI document given with `--openapi <file>` (the JSON the API serves next to its
 * documentation), else from the controllers of `packages/core` and `packages/plugins`: their prefix, their route
 * decorators, and the routes they inherit from their base classes.
 *
 * A new tool fails the check when a route it calls or states is missing, when it states no route, no group or no
 * permissions, when its file imports a database layer, or when it is registered without its metadata. A tool that
 * exists today (listed in `mcp-tool-route-check.existing-tools.json`) is reported and never fails the build: MCP
 * clients keep every tool they are offered. `--write` records the existing tools that failed in
 * `packages/mcp-server/src/lib/config/tool-route-availability.ts`, which the agent tool catalogue reads only where a
 * tenant turned `ai.mcp.hideFailingTools` on.
 *
 * Run from the repository root: `node tools/scripts/mcp-tool-route-check.mjs [--openapi <file>] [--write]`
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * The compiler, loaded with `require` so a job without an install can hand it over through `NODE_PATH`, as the
 * platform gates job does for the GraphQL composition gate.
 */
function loadCompiler() {
	try {
		return createRequire(import.meta.url)('typescript');
	} catch (error) {
		console.error(`Cannot load the TypeScript compiler this check reads the sources with: ${error.message}`);
		console.error('Install the workspace dependencies, or point NODE_PATH at a folder that holds typescript.');
		process.exit(2);
	}
}

const ts = loadCompiler();

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOOLS_DIR = 'packages/mcp-server/src/lib/tools';
const CONTROLLER_ROOTS = ['packages/core/src', 'packages/plugins'];
const EXISTING_TOOLS_FILE = 'tools/scripts/mcp-tool-route-check.existing-tools.json';
const AVAILABILITY_FILE = 'packages/mcp-server/src/lib/config/tool-route-availability.ts';

const LEGACY_REGISTRARS = new Set(['registerTool', 'registerNoArgsTool', 'registerCollaborationTool']);
/** The server's own registration methods, which some tools call directly. */
const SDK_REGISTRARS = new Set(['tool', 'registerTool']);
const CONVENTION_REGISTRARS = new Set(['registerReadTool', 'registerWriteTool']);
const DECLARATION = 'declareToolMetadata';
const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const ROUTE_DECORATORS = new Map([
	['Get', 'GET'],
	['Post', 'POST'],
	['Put', 'PUT'],
	['Patch', 'PATCH'],
	['Delete', 'DELETE']
]);
/** `CrudFactory(...)` returns a class with the routes of `CrudController`. */
const CLASS_FACTORIES = new Map([['CrudFactory', 'CrudController']]);
/** Helpers of the tools whose first argument is a path they read. */
const GET_HELPERS = new Set(['readAllPages']);
/** A path handed to another helper, whose method the scan cannot tell: a route of any method serves it. */
const ANY_METHOD = '*';
/** A path segment built from a value: it fills a route parameter. */
const VALUE = '${}';
/** Modules that reach the database instead of a route. */
const DATABASE_MODULES = [
	/^typeorm(\/|$)/,
	/^@mikro-orm\//,
	/^knex$/,
	/^pg$/,
	/^mysql2?$/,
	/^(better-)?sqlite3$/,
	/^@gauzy\/core(\/|$)/
];

const parsedFiles = new Map();

/** A source file, parsed once. */
function parsedFile(file) {
	if (!parsedFiles.has(file)) {
		const text = readFileSync(file, 'utf8');
		parsedFiles.set(file, ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
	}
	return parsedFiles.get(file);
}

function filesUnder(directory, keep) {
	if (!existsSync(directory)) {
		return [];
	}
	const files = [];
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const isBuildFolder = entry.name === 'node_modules' || entry.name === 'dist';
		const isHidden = entry.name.startsWith('.');
		if (isBuildFolder || isHidden) {
			continue;
		}
		const full = join(directory, entry.name);
		if (entry.isDirectory()) {
			files.push(...filesUnder(full, keep));
		} else if (keep(entry.name)) {
			files.push(full);
		}
	}
	return files.sort();
}

const repositoryPath = (file) => relative(ROOT, file).split(sep).join('/');
const segmentsOf = (path) => path.split('?')[0].split('/').filter(Boolean);
const isParam = (segment) => segment.startsWith(':') || /^\{[^}]+\}$/.test(segment);

/** Whether a binding (a parameter, a destructuring) names this identifier. */
function bindsName(binding, name) {
	if (ts.isIdentifier(binding)) {
		return binding.text === name;
	}
	if (ts.isObjectBindingPattern(binding) || ts.isArrayBindingPattern(binding)) {
		return binding.elements.some((element) => !ts.isOmittedExpression(element) && bindsName(element.name, name));
	}
	return false;
}

function namedImportsOf(statement) {
	const bindings = statement.importClause?.namedBindings;
	if (!bindings || !ts.isNamedImports(bindings)) {
		return [];
	}
	return bindings.elements.map((element) => element.name.text);
}

/** The relative module a file imports this name from, as a file path. */
function importedModuleOf(name, source) {
	for (const statement of source.statements) {
		if (!ts.isImportDeclaration(statement)) {
			continue;
		}
		const specifier = statement.moduleSpecifier;
		const isRelative = ts.isStringLiteral(specifier) && specifier.text.startsWith('.');
		if (!isRelative) {
			continue;
		}
		if (!namedImportsOf(statement).includes(name)) {
			continue;
		}
		const base = resolve(dirname(source.fileName), specifier.text);
		return [`${base}.ts`, join(base, 'index.ts')].find((candidate) => existsSync(candidate));
	}
	return undefined;
}

function declarationIn(statements, name) {
	for (const statement of statements) {
		if (!ts.isVariableStatement(statement)) {
			continue;
		}
		const found = statement.declarationList.declarations.find((declaration) => bindsName(declaration.name, name));
		if (found) {
			return found;
		}
	}
	return undefined;
}

/**
 * The initializer of the constant a name stands for at a node: looked up scope by scope, a parameter of that name
 * hiding the scopes around it, then among the constants the file imports from its own package.
 */
function constantNamed(name, from) {
	for (let scope = from; scope; scope = scope.parent) {
		const isParameter =
			ts.isFunctionLike(scope) && scope.parameters.some((parameter) => bindsName(parameter.name, name));
		if (isParameter) {
			return undefined;
		}
		const declaration = declarationIn(scope.statements ?? [], name);
		if (declaration) {
			return declaration.initializer;
		}
	}
	const source = from.getSourceFile();
	const module = importedModuleOf(name, source);
	if (!module) {
		return undefined;
	}
	return declarationIn(parsedFile(module).statements, name)?.initializer;
}

/** The texts a template part can stand for; a value where the scan cannot tell. */
function partTexts(expression) {
	const texts = textsOf(expression);
	if (texts.length === 0) {
		return [VALUE];
	}
	return texts;
}

function templateTexts(template) {
	let texts = [template.head.text];
	for (const span of template.templateSpans) {
		const parts = partTexts(span.expression);
		texts = texts.flatMap((text) => parts.map((part) => `${text}${part}${span.literal.text}`));
	}
	return texts;
}

/**
 * The texts an expression spells: a literal, a template, a constant, either branch of a condition. An expression the
 * scan cannot follow (a parameter, a call) spells none.
 */
function textsOf(expression) {
	if (!expression) {
		return [];
	}
	if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
		return [expression.text];
	}
	if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression)) {
		return textsOf(expression.expression);
	}
	if (ts.isConditionalExpression(expression)) {
		return [...textsOf(expression.whenTrue), ...textsOf(expression.whenFalse)];
	}
	if (ts.isIdentifier(expression)) {
		return textsOf(constantNamed(expression.text, expression));
	}
	if (ts.isTemplateExpression(expression)) {
		return templateTexts(expression);
	}
	return [];
}

/** The segments of an API path after `/api`, a segment built from a value as `${}`; none for another path. */
function apiSegmentsOf(path) {
	const [prefix, ...segments] = segmentsOf(path);
	if (prefix !== 'api') {
		return undefined;
	}
	return segments.map((segment) => {
		const fromValue = segment.includes(VALUE) || isParam(segment);
		if (fromValue) {
			return VALUE;
		}
		return segment;
	});
}

/** Where a node is: `<file>:<line>`. */
function whereOf(node) {
	const source = node.getSourceFile();
	const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
	return `${repositoryPath(source.fileName)}:${line}`;
}

/** The method and the path argument of a call that reaches the API, if it is one. */
function methodAndPathOf(call) {
	const [path] = call.arguments;
	const callee = call.expression;
	if (!path) {
		return undefined;
	}
	const isPropertyCall = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression);
	const onApiClient = isPropertyCall && callee.expression.text === 'apiClient';
	if (onApiClient) {
		const method = callee.name.text.toUpperCase();
		if (HTTP_METHODS.has(method)) {
			return { method, path };
		}
		return undefined;
	}
	if (!ts.isIdentifier(callee)) {
		return undefined;
	}
	if (GET_HELPERS.has(callee.text)) {
		return { method: 'GET', path };
	}
	return { method: ANY_METHOD, path };
}

/** The API calls one call expression makes, one per path it can spell. */
function apiCallsAt(call) {
	const target = methodAndPathOf(call);
	if (!target) {
		return [];
	}
	const where = whereOf(call);
	return textsOf(target.path).flatMap((path) => {
		const segments = apiSegmentsOf(path);
		if (!segments) {
			return [];
		}
		return [{ method: target.method, segments, label: `${target.method} ${path}`, where }];
	});
}

function isFunctionValue(node) {
	if (!node) {
		return false;
	}
	return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

function functionIn(statements, name) {
	for (const statement of statements) {
		const isNamedFunction = ts.isFunctionDeclaration(statement) && statement.name?.text === name;
		if (isNamedFunction) {
			return statement;
		}
		const initializer = declarationIn([statement], name)?.initializer;
		if (isFunctionValue(initializer)) {
			return initializer;
		}
	}
	return undefined;
}

/** The function a name stands for at a node, declared in a scope around it within the same file. */
function functionNamed(name, from) {
	for (let scope = from; scope; scope = scope.parent) {
		const found = functionIn(scope.statements ?? [], name);
		if (found) {
			return found;
		}
	}
	return undefined;
}

/** Every API call made under a node, and inside the functions of its file it calls. */
function apiCallsUnder(node, seen = new Set()) {
	const calls = [];
	const visit = (child) => {
		if (ts.isCallExpression(child)) {
			calls.push(...apiCallsAt(child));
			calls.push(...callsOfLocalFunction(child, seen));
		}
		ts.forEachChild(child, visit);
	};
	visit(node);
	return calls;
}

function callsOfLocalFunction(call, seen) {
	if (!ts.isIdentifier(call.expression)) {
		return [];
	}
	const name = call.expression.text;
	if (seen.has(name)) {
		return [];
	}
	const body = functionNamed(name, call);
	if (!body) {
		return [];
	}
	seen.add(name);
	return apiCallsUnder(body, seen);
}

/** An object literal an expression is, or the constant it names stands for. */
function objectLiteralOf(expression) {
	if (!expression) {
		return undefined;
	}
	if (ts.isIdentifier(expression)) {
		return objectLiteralOf(constantNamed(expression.text, expression));
	}
	if (ts.isObjectLiteralExpression(expression)) {
		return expression;
	}
	return undefined;
}

/** The value an object literal gives a property: stated, shorthand, or from an object it spreads. */
function propertyNamed(object, name) {
	for (const property of [...object.properties].reverse()) {
		const stated = ts.isPropertyAssignment(property) && property.name.getText() === name;
		if (stated) {
			return property.initializer;
		}
		const shorthand = ts.isShorthandPropertyAssignment(property) && property.name.text === name;
		if (shorthand) {
			return constantNamed(name, property);
		}
		const spreadValue = spreadPropertyNamed(property, name);
		if (spreadValue) {
			return spreadValue;
		}
	}
	return undefined;
}

function spreadPropertyNamed(property, name) {
	if (!ts.isSpreadAssignment(property)) {
		return undefined;
	}
	const spread = objectLiteralOf(property.expression);
	if (!spread) {
		return undefined;
	}
	return propertyNamed(spread, name);
}

/** A route an object literal states: `{ method: 'POST', path: '/api/...' }`; `invalid` when it cannot be read. */
function statedRoute(candidate) {
	const expression = objectLiteralOf(candidate);
	if (!expression) {
		return 'invalid';
	}
	const [method] = textsOf(propertyNamed(expression, 'method'));
	const [path] = textsOf(propertyNamed(expression, 'path'));
	const segments = apiSegmentsOf(path ?? '');
	const readable = HTTP_METHODS.has(method) && segments !== undefined;
	if (!readable) {
		return 'invalid';
	}
	return {
		method,
		segments,
		label: `${method} ${path}`,
		where: whereOf(expression)
	};
}

/** The names a permission list states: string literals and enum members (`PermissionsEnum.X`). */
function statedPermissions(expression) {
	if (!expression || !ts.isArrayLiteralExpression(expression)) {
		return undefined;
	}
	return expression.elements.map((element) => {
		if (ts.isPropertyAccessExpression(element)) {
			return element.name.text;
		}
		const [text] = textsOf(element);
		return text ?? element.getText();
	});
}

/** What a metadata literal declares; `unreadable` when it is not an object literal the check can read. */
function declarationOf(candidate) {
	const expression = objectLiteralOf(candidate);
	if (!expression) {
		return 'unreadable';
	}
	const [group] = textsOf(propertyNamed(expression, 'group'));
	const routeExpression = propertyNamed(expression, 'route');
	const readsExpression = propertyNamed(expression, 'reads');
	let reads = [];
	if (readsExpression && ts.isArrayLiteralExpression(readsExpression)) {
		reads = readsExpression.elements.map(statedRoute);
	}
	let route;
	if (routeExpression) {
		route = statedRoute(routeExpression);
	}
	return { group, route, reads, permissions: statedPermissions(propertyNamed(expression, 'permissions')) };
}

/** A tool registered on the server itself: `server.tool('name', …)`. */
function sdkRegistrationAt(call) {
	const callee = call.expression;
	const [first] = call.arguments;
	const isServerMethod = ts.isPropertyAccessExpression(callee) && SDK_REGISTRARS.has(callee.name.text);
	const named = !!first && ts.isStringLiteral(first);
	if (!isServerMethod || !named) {
		return undefined;
	}
	return { name: first.text, legacy: true, calls: apiCallsUnder(call) };
}

/** A tool registered before the conventions: `registerTool(server, 'name', …)`. */
function legacyRegistrationAt(call) {
	const [, name] = call.arguments;
	if (!name || !ts.isStringLiteral(name)) {
		return undefined;
	}
	return { name: name.text, legacy: true, calls: apiCallsUnder(call) };
}

/** A tool registered with its metadata: `registerWriteTool(server, { name, metadata, … })`. */
function conventionRegistrationAt(call) {
	const definition = objectLiteralOf(call.arguments[1]);
	if (!definition) {
		return undefined;
	}
	const [name] = textsOf(propertyNamed(definition, 'name'));
	if (!name) {
		return undefined;
	}
	const declaration = declarationOf(propertyNamed(definition, 'metadata'));
	return { name, legacy: false, declaration, calls: apiCallsUnder(call) };
}

/** The metadata a tool declares on its own: `declareToolMetadata('name', { … })`. */
function declarationAt(call) {
	const [name, metadata] = call.arguments;
	if (!name || !ts.isStringLiteral(name)) {
		return undefined;
	}
	return { name: name.text, legacy: false, declaration: declarationOf(metadata), calls: [] };
}

/** A tool a call registers or declares, with what the check reads of it. */
function registrationAt(call) {
	if (!ts.isIdentifier(call.expression)) {
		return sdkRegistrationAt(call);
	}
	const registrar = call.expression.text;
	if (LEGACY_REGISTRARS.has(registrar)) {
		return legacyRegistrationAt(call);
	}
	if (CONVENTION_REGISTRARS.has(registrar)) {
		return conventionRegistrationAt(call);
	}
	if (registrar === DECLARATION) {
		return declarationAt(call);
	}
	return undefined;
}

function requiredModuleOf(node) {
	const isNamedCall = ts.isCallExpression(node) && ts.isIdentifier(node.expression);
	if (!isNamedCall || node.expression.text !== 'require') {
		return undefined;
	}
	const [argument] = node.arguments;
	if (!argument || !ts.isStringLiteral(argument)) {
		return undefined;
	}
	return argument.text;
}

/** The module an import declaration or a `require` call names. */
function moduleNamedBy(node) {
	const isImport = ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier);
	if (isImport) {
		return node.moduleSpecifier.text;
	}
	return requiredModuleOf(node);
}

/** The modules a file imports that reach the database. */
function databaseImportsOf(source) {
	const modules = [];
	const visit = (node) => {
		const module = moduleNamedBy(node);
		const reachesDatabase = !!module && DATABASE_MODULES.some((pattern) => pattern.test(module));
		if (reachesDatabase) {
			modules.push(module);
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return modules;
}

/** Merges what each registration and declaration of one tool name says. */
function merged(tools, registration, file, databaseImports) {
	const known = tools.get(registration.name) ?? {
		name: registration.name,
		file: repositoryPath(file),
		registeredLegacy: false,
		declaration: undefined,
		calls: [],
		databaseImports: []
	};
	known.registeredLegacy = known.registeredLegacy || registration.legacy;
	known.declaration = registration.declaration ?? known.declaration;
	known.calls.push(...registration.calls);
	known.databaseImports.push(...databaseImports);
	tools.set(registration.name, known);
}

/** Every tool of these sources (`{ file, source }`), by name. */
export function toolsOf(sources) {
	const tools = new Map();
	for (const { file, source } of sources) {
		const databaseImports = databaseImportsOf(source);
		const visit = (node) => {
			let registration;
			if (ts.isCallExpression(node)) {
				registration = registrationAt(node);
			}
			if (registration) {
				merged(tools, registration, file, databaseImports);
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	return [...tools.values()].sort((left, right) => left.name.localeCompare(right.name));
}

/** A source text parsed as a file of this path (for checks over sources that are not on disk). */
export function sourceOf(file, text) {
	return { file, source: ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true) };
}

/** The tool sources of a repository, specs left out. */
export function toolSources(root = ROOT) {
	const files = filesUnder(join(root, TOOLS_DIR), (name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'));
	return files.map((file) => ({ file, source: parsedFile(file) }));
}

/** The routes of an OpenAPI document: method and segments after `/api`, `{name}` standing for a parameter. */
export function openApiRoutes(document) {
	const routes = [];
	for (const [path, item] of Object.entries(document?.paths ?? {})) {
		let segments = segmentsOf(path);
		if (segments[0] === 'api') {
			segments = segments.slice(1);
		}
		for (const method of Object.keys(item ?? {})) {
			const upper = method.toUpperCase();
			if (HTTP_METHODS.has(upper)) {
				routes.push({ method: upper, segments });
			}
		}
	}
	return routes;
}

function decoratorsOf(node) {
	if (!ts.canHaveDecorators(node)) {
		return [];
	}
	return ts.getDecorators(node) ?? [];
}

/** The name and arguments of a decorator call: `@Get(':id')`. */
function decoratorCall(decorator) {
	const call = decorator.expression;
	const isNamedCall = ts.isCallExpression(call) && ts.isIdentifier(call.expression);
	if (!isNamedCall) {
		return undefined;
	}
	return { name: call.expression.text, argument: call.arguments[0] };
}

/** The paths a route or controller decorator states: none stated is the path of what it decorates. */
function decoratedPaths(argument) {
	if (!argument) {
		return [''];
	}
	if (ts.isArrayLiteralExpression(argument)) {
		return argument.elements.flatMap(textsOf);
	}
	return textsOf(argument);
}

function baseClassOf(node) {
	const clause = node.heritageClauses?.find((heritage) => heritage.token === ts.SyntaxKind.ExtendsKeyword);
	const expression = clause?.types[0]?.expression;
	if (!expression) {
		return undefined;
	}
	const isFactoryCall = ts.isCallExpression(expression) && ts.isIdentifier(expression.expression);
	if (isFactoryCall) {
		return CLASS_FACTORIES.get(expression.expression.text) ?? expression.expression.text;
	}
	if (ts.isIdentifier(expression)) {
		return expression.text;
	}
	return undefined;
}

function classRoutes(node) {
	const routes = [];
	for (const member of node.members) {
		for (const decorator of decoratorsOf(member)) {
			const call = decoratorCall(decorator);
			const method = ROUTE_DECORATORS.get(call?.name ?? '');
			if (!method) {
				continue;
			}
			for (const path of decoratedPaths(call.argument)) {
				routes.push({ method, segments: segmentsOf(path) });
			}
		}
	}
	let prefixes = [];
	const controller = decoratorsOf(node)
		.map(decoratorCall)
		.find((call) => call?.name === 'Controller');
	if (controller) {
		prefixes = decoratedPaths(controller.argument);
	}
	return { prefixes, routes, base: baseClassOf(node) };
}

function withInherited(declared, classes, seen) {
	seen.add(declared);
	const bases = (classes.get(declared.base ?? '') ?? []).filter((base) => !seen.has(base));
	return [...declared.routes, ...bases.flatMap((base) => withInherited(base, classes, seen))];
}

/** The routes the controllers of the core and the plugins serve, each prefixed by its controller's path. */
export function controllerRoutes(root = ROOT) {
	const classes = new Map();
	const controllers = [];
	const files = CONTROLLER_ROOTS.flatMap((directory) =>
		filesUnder(join(root, directory), (name) => name.endsWith('.controller.ts'))
	);
	for (const file of files) {
		for (const statement of parsedFile(file).statements.filter(ts.isClassDeclaration)) {
			const declared = classRoutes(statement);
			const name = statement.name?.text ?? '';
			classes.set(name, [...(classes.get(name) ?? []), declared]);
			if (declared.prefixes.length > 0) {
				controllers.push(declared);
			}
		}
	}
	return controllers.flatMap((controller) => {
		const routes = withInherited(controller, classes, new Set());
		return controller.prefixes.flatMap((prefix) =>
			routes.map((route) => ({ method: route.method, segments: [...segmentsOf(prefix), ...route.segments] }))
		);
	});
}

/** Whether a route has the call's method and shape: each fixed segment the same, each parameter filled. */
function fits(route, call) {
	const sameMethod = call.method === ANY_METHOD || route.method === call.method;
	const sameLength = route.segments.length === call.segments.length;
	if (!sameMethod || !sameLength) {
		return false;
	}
	return route.segments.every((segment, index) => isParam(segment) || segment === call.segments[index]);
}

/** The first parameter of the route a fixed word of the call fills, or -1. */
function wordInParamAt(route, call) {
	return route.segments.findIndex((segment, index) => isParam(segment) && call.segments[index] !== VALUE);
}

/**
 * Why no route serves a call, or nothing when one does. A fixed word where the route expects a value (`/employee/me`
 * on `/employee/:id`) is read as that value and refused, so it serves nothing.
 */
export function whyUnserved(call, routes) {
	const fitting = routes.filter((route) => fits(route, call));
	if (fitting.length === 0) {
		return 'no route';
	}
	if (fitting.some((route) => wordInParamAt(route, call) < 0)) {
		return undefined;
	}
	const [route] = fitting;
	const index = wordInParamAt(route, call);
	return `\`${call.segments[index]}\` fills ${route.segments[index]} of /${route.segments.join('/')}`;
}

/** What is wrong with what a new tool declares. */
function declarationProblems(tool) {
	const declaration = tool.declaration;
	if (declaration === undefined) {
		return [
			'registered without its metadata: register it with registerReadTool or registerWriteTool, or declare it with declareToolMetadata'
		];
	}
	if (declaration === 'unreadable') {
		return ['its metadata is not an object literal next to its registration, which the check reads'];
	}
	const problems = [];
	if (!declaration.group) {
		problems.push('states no group');
	}
	if (declaration.route === undefined) {
		problems.push('states no route');
	}
	if (declaration.permissions === undefined) {
		problems.push('states no permissions (an empty list for a route that requires none)');
	}
	const invalidRoutes = [declaration.route, ...declaration.reads].filter((route) => route === 'invalid');
	if (invalidRoutes.length > 0) {
		problems.push('states a route that is not `{ method, path }` with a method and a path under /api');
	}
	return problems;
}

function routesOfTool(tool) {
	const declaration = tool.declaration;
	if (typeof declaration !== 'object') {
		return tool.calls;
	}
	const stated = [declaration.route, ...declaration.reads].filter((route) => typeof route === 'object');
	return [...stated, ...tool.calls];
}

function routeProblems(tool, routes) {
	return routesOfTool(tool).flatMap((call) => {
		const why = whyUnserved(call, routes);
		if (!why) {
			return [];
		}
		return [{ reason: `${call.label}: ${why}`, where: call.where }];
	});
}

/**
 * Checks every tool against the routes. A new tool (not in `existingTools`) with a problem fails; an existing one is
 * reported, and its problems make up the availability the agent tool catalogue reads.
 */
export function checkToolRoutes(tools, routes, existingTools) {
	const failures = [];
	const reported = [];
	const availability = {};
	for (const tool of tools) {
		const existing = existingTools.has(tool.name);
		const problems = routeProblems(tool, routes);
		for (const module of tool.databaseImports) {
			problems.push({
				reason: `imports ${module}: a tool calls a REST route, never the database`,
				where: tool.file
			});
		}
		if (!existing) {
			problems.push(...declarationProblems(tool).map((reason) => ({ reason, where: tool.file })));
		}
		if (problems.length === 0) {
			continue;
		}
		const entries = problems.map((problem) => ({ tool: tool.name, ...problem }));
		if (existing) {
			reported.push(...entries);
			availability[tool.name] = [...new Set(problems.map((problem) => problem.reason))];
		} else {
			failures.push(...entries);
		}
	}
	return { checked: tools.length, failures, reported, availability };
}

const quoted = (text) => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;

/** The availability module `--write` writes: the existing tools that failed the check, each with why. */
export function renderAvailability(availability) {
	const entries = Object.keys(availability)
		.sort()
		.map((name) => `\t${name}: [${availability[name].map(quoted).join(', ')}]`);
	let body = '{}';
	if (entries.length > 0) {
		body = `{\n${entries.join(',\n')}\n}`;
	}
	return [
		'/**',
		' * Written by `node tools/scripts/mcp-tool-route-check.mjs --write`: the existing MCP tools whose routes the check',
		' * did not find, each with why. MCP clients are offered them as before; the agent tool catalogue withholds them only',
		' * where a tenant turned `ai.mcp.hideFailingTools` on.',
		' */',
		`export const TOOL_ROUTE_FAILURES: Readonly<Record<string, readonly string[]>> = ${body};`,
		''
	].join('\n');
}

async function formatted(file, text) {
	try {
		const prettier = await import('prettier');
		const options = await prettier.resolveConfig(file);
		return await prettier.format(text, { ...options, filepath: file });
	} catch {
		return text;
	}
}

function argumentsOf(argv) {
	const options = { openapi: undefined, write: false };
	for (let index = 0; index < argv.length; index += 1) {
		if (argv[index] === '--write') {
			options.write = true;
		} else if (argv[index] === '--openapi') {
			index += 1;
			options.openapi = argv[index];
		}
	}
	return options;
}

function print(title, entries, write) {
	if (entries.length === 0) {
		return;
	}
	write(title);
	for (const entry of entries) {
		write(`  ${entry.tool}: ${entry.reason} (${entry.where})`);
	}
	write('');
}

async function main(argv) {
	const options = argumentsOf(argv);
	let routes;
	let source;
	if (options.openapi) {
		routes = openApiRoutes(JSON.parse(readFileSync(options.openapi, 'utf8')));
		source = `the OpenAPI document ${options.openapi}`;
	} else {
		routes = controllerRoutes();
		source = 'the controllers of packages/core and packages/plugins';
	}
	const existingTools = new Set(JSON.parse(readFileSync(join(ROOT, EXISTING_TOOLS_FILE), 'utf8')));
	const result = checkToolRoutes(toolsOf(toolSources()), routes, existingTools);

	print(
		'REPORTED: existing tools whose routes were not found (MCP clients keep them):',
		result.reported,
		console.warn
	);
	if (options.write) {
		const file = join(ROOT, AVAILABILITY_FILE);
		writeFileSync(file, await formatted(file, renderAvailability(result.availability)));
		console.log(
			`Wrote the availability of ${Object.keys(result.availability).length} failing existing tool(s) to ${AVAILABILITY_FILE}.`
		);
	}
	if (result.failures.length > 0) {
		print(
			'FAILED: a new MCP tool does not call an existing route the way it declares:',
			result.failures,
			console.error
		);
		console.error(
			'A tool calls a REST route of the platform as the signed-in user, never the database, and states that route ' +
				'with its group and permissions next to its registration (registerReadTool, registerWriteTool).'
		);
		process.exitCode = 1;
		return;
	}
	console.log(
		`PASSED: ${result.checked} MCP tool(s) checked against ${routes.length} route(s) of ${source}; ` +
			`${result.reported.length} problem(s) of existing tools reported.`
	);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	await main(process.argv.slice(2));
}
