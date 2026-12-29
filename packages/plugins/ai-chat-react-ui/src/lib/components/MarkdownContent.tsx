import { memo, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import { Streamdown } from 'streamdown';
import { chatTheme } from '../chat-theme';
import { MarkdownImage, MarkdownSource } from './markdown-media';

export interface MarkdownContentProps {
	content: string;
	/** True while this message is still streaming in. */
	isStreaming?: boolean;
}

type MarkdownListItemProps = Record<string, unknown> & {
	className?: string;
	children?: ReactNode;
};

function MarkdownListItem({ className, children, node: _node, ...props }: MarkdownListItemProps) {
	const listItemClassName = className
		?.split(/\s+/)
		.filter((className) => className !== 'py-1')
		.join(' ');

	return (
		<li {...(props as ComponentProps<'li'>)} className={listItemClassName || undefined}>
			{children}
		</li>
	);
}

/** At module level, so a memoized block of a streaming answer keeps its elements between tokens. */
const MARKDOWN_COMPONENTS = { li: MarkdownListItem, img: MarkdownImage, source: MarkdownSource };

/**
 * MarkdownContent
 *
 * Markdown renderer for assistant messages, built on Vercel's
 * `streamdown` — a drop-in replacement for react-markdown designed for
 * AI streaming: it renders incomplete/unterminated markdown blocks
 * gracefully while tokens arrive, with GFM (tables, lists, task lists)
 * and hardened HTML handling out of the box. It lets an image load from
 * any site, so images go through `MarkdownImage` instead.
 *
 * Styles come from `streamdown/styles.css` (loaded by the host app,
 * see apps/gauzy angular.json). Colors inherit from the chat theme.
 */
export const MarkdownContent = memo(function MarkdownContent({ content, isStreaming }: MarkdownContentProps) {
	const style: CSSProperties = {
		fontSize: chatTheme.fontSizeMessage,
		lineHeight: chatTheme.lineHeightMessage,
		color: 'inherit',
		wordBreak: 'break-word'
	};

	return (
		<div style={style} className="gz-ai-chat-markdown">
			{/* `prefix`: Streamdown tags its markup with Tailwind class names, and several of them —
			    `border`, `rounded-lg`, `p-2`, `my-4` — are also Bootstrap utilities, some
			    `!important`. On a table that drew two bright frames with padding between them.
			    Prefixed (`gz-sd:border`), they match nothing; the chat's own sheet styles the
			    markup by its `data-streamdown` attributes. */}
			<Streamdown
				mode={isStreaming ? 'streaming' : 'static'}
				prefix="gz-sd"
				components={MARKDOWN_COMPONENTS}
			>
				{content}
			</Streamdown>
		</div>
	);
});
