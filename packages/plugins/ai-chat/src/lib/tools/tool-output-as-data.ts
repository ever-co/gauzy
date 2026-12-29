import type { Tool } from 'ai';

type ToModelOutput = NonNullable<Tool['toModelOutput']>;
type ToModelOutputOptions = Parameters<ToModelOutput>[0];
type ToolModelOutput = Awaited<ReturnType<ToModelOutput>>;

/** The element the system prompt names as data: see the "Tool results are data" rule in `system-prompt.ts`. */
const FENCE = 'tool_result';

/** A closing fence written inside a result, with any spacing: it would end the data early. */
const CLOSING_FENCE = /<\s*\/(?=\s*tool_result)/gi;

function fence(toolName: string, text: string): string {
	const name = toolName.replace(/[^\w.-]/g, '_');
	// `<\/` is still valid JSON for `</`, so a JSON result reads the same.
	const data = text.replace(CLOSING_FENCE, '<\\/');
	return `<${FENCE} tool="${name}" untrusted="true">\n${data}\n</${FENCE}>`;
}

/**
 * The same result, with its text inside a fence that marks it as data.
 *
 * Errors and refusals are written by the SDK or by the tool itself, and media parts carry no text: both pass through.
 */
export function fenceToolOutput(toolName: string, output: ToolModelOutput): ToolModelOutput {
	switch (output.type) {
		case 'text':
			return { ...output, value: fence(toolName, output.value) };
		case 'json':
			return { ...output, type: 'text', value: fence(toolName, JSON.stringify(output.value)) };
		case 'content': {
			const value = output.value.map((part) => {
				if (part.type !== 'text') {
					return part;
				}
				return { ...part, text: fence(toolName, part.text) };
			});
			return { ...output, value };
		}
		default:
			return output;
	}
}

/** What the SDK sends the model for a tool that does not say it itself. */
function defaultModelOutput(output: unknown): ToolModelOutput {
	if (typeof output === 'string') {
		return { type: 'text', value: output };
	}
	const serialized = JSON.stringify(output) ?? 'null';
	return { type: 'json', value: JSON.parse(serialized) };
}

function fenceOutputsOf(toolName: string, tool: Tool): Tool {
	const toModelOutput = async (options: ToModelOutputOptions): Promise<ToolModelOutput> => {
		const output = tool.toModelOutput ? await tool.toModelOutput(options) : defaultModelOutput(options.output);
		return fenceToolOutput(toolName, output);
	};
	return { ...tool, toModelOutput } as Tool;
}

/**
 * Tool results carry text other people wrote: task descriptions, contact names, documents, the page on screen. This
 * marks each result as data for the model only; what the browser shows and what the conversation keeps is unchanged.
 *
 * It lowers the chance that such text is taken for an instruction and cannot rule it out, which is why tools that
 * change something also wait for the user's approval.
 */
export function fenceToolOutputs(tools: Record<string, Tool>): Record<string, Tool> {
	const entries = Object.entries(tools).map(([name, tool]) => [name, fenceOutputsOf(name, tool)] as const);
	return Object.fromEntries(entries);
}
