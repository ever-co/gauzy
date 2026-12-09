import { readFileSync } from 'fs';
import { join } from 'path';
import * as ts from 'typescript';

/**
 * Regression guard for two bindings that fail silently.
 *
 * `EmbeddingService` injects its model source and its options as optional tokens, so a process that binds neither
 * still boots. The cost of that tolerance: if a provider in `docs.module.ts` is dropped, nothing fails, and every
 * document is indexed keyword-only from then on. Read from the module source for the reason the knowledge-search
 * binding spec gives: instantiating `DocsModule` drags in both ORMs and the whole knowledge pipeline. The source is
 * parsed rather than matched as text, so a provider that is commented out counts as missing.
 */

/** Whether a node is the `@Module(...)` call of a decorator. */
function isModuleDecoratorCall(node: ts.Node): node is ts.CallExpression {
	if (!ts.isCallExpression(node) || !ts.isDecorator(node.parent)) {
		return false;
	}
	return ts.isIdentifier(node.expression) && node.expression.text === 'Module';
}

/** Whether a metadata property is `providers: [...]`. */
function isProvidersProperty(property: ts.ObjectLiteralElementLike): property is ts.PropertyAssignment {
	return ts.isPropertyAssignment(property) && property.name.getText() === 'providers';
}

/** The entries of the `providers` array of one `@Module(...)` call. */
function providersOf(call: ts.CallExpression): readonly ts.Expression[] {
	const [metadata] = call.arguments;
	if (!metadata || !ts.isObjectLiteralExpression(metadata)) {
		return [];
	}
	const providers = metadata.properties.find(isProvidersProperty);
	if (!providers || !ts.isArrayLiteralExpression(providers.initializer)) {
		return [];
	}
	return providers.initializer.elements;
}

/** One provider object written as `provide: X, useExisting: Y`, its properties in source order. */
function describeProvider(provider: ts.ObjectLiteralExpression): string {
	return provider.properties
		.filter(ts.isPropertyAssignment)
		.map((property) => `${property.name.getText()}: ${property.initializer.getText()}`)
		.join(', ');
}

/** Every provider object declared in the `@Module(...)` metadata of a source file. */
function moduleProviderBindings(source: ts.SourceFile): string[] {
	const bindings: string[] = [];
	const visit = (node: ts.Node): void => {
		if (isModuleDecoratorCall(node)) {
			const objects = providersOf(node).filter(ts.isObjectLiteralExpression);
			bindings.push(...objects.map(describeProvider));
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return bindings;
}

const parse = (fileName: string, text: string): ts.SourceFile =>
	ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);

describe('embedding service bindings', () => {
	const modulePath = join(__dirname, '..', '..', 'docs.module.ts');
	const bindings = moduleProviderBindings(parse(modulePath, readFileSync(modulePath, 'utf8')));

	it('binds the model source to the plugin AI seam', () => {
		expect(bindings).toContain('provide: EMBEDDING_MODEL_SOURCE, useExisting: DocsAiService');
	});

	it('binds the batch size the plugin reads from its environment', () => {
		expect(bindings).toContain('provide: EMBEDDING_SERVICE_OPTIONS, useValue: DOCS_EMBEDDING_SERVICE_OPTIONS');
	});

	it('counts a commented-out provider as missing', () => {
		const text = [
			'@Module({',
			'	providers: [',
			'		// { provide: EMBEDDING_MODEL_SOURCE, useExisting: DocsAiService },',
			'		{ provide: EMBEDDING_SERVICE_OPTIONS, useValue: DOCS_EMBEDDING_SERVICE_OPTIONS }',
			'	]',
			'})',
			'export class DocsModule {}'
		].join('\n');

		expect(moduleProviderBindings(parse('in-memory.module.ts', text))).toEqual([
			'provide: EMBEDDING_SERVICE_OPTIONS, useValue: DOCS_EMBEDDING_SERVICE_OPTIONS'
		]);
	});
});
