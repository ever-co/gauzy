import { Script } from 'node:vm';
import { BadRequestException } from '@nestjs/common';

/** The longest a template may take. The shipped ones need a few milliseconds. */
export const TEMPLATE_RENDER_TIMEOUT_MS = 2000;

const RENDER_TIMEOUT_CODE = 'ERR_SCRIPT_EXECUTION_TIMEOUT';

const renderScript = new Script('render()');

/**
 * Renders a compiled template and gives up after {@link TEMPLATE_RENDER_TIMEOUT_MS}.
 *
 * A template is written by the people of a workspace, and loops inside loops multiply: a few hundred characters can keep
 * the whole API busy for hours. Rendering cannot be interrupted from the outside, except by the time limit of Node's
 * `vm`. It is used for that limit only and shuts nothing in.
 *
 * @param template - The template, as Handlebars compiled it.
 * @param data - The values it is filled with.
 * @returns The rendered text.
 * @throws BadRequestException when the template takes too long.
 */
export function renderTemplate(template: (data: unknown) => string, data: unknown): string {
	try {
		return renderScript.runInNewContext({ render: () => template(data) }, { timeout: TEMPLATE_RENDER_TIMEOUT_MS });
	} catch (error) {
		if (error?.code === RENDER_TIMEOUT_CODE) {
			throw new BadRequestException('This template takes too long to render. Remove loops inside other loops.');
		}
		throw error;
	}
}
