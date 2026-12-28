import { useState, type ComponentProps, type CSSProperties } from 'react';
import { chatTheme } from '../chat-theme';

/** Streamdown's stand-in address for an image whose Markdown is still streaming in. */
const UNFINISHED_IMAGE_SCHEME = 'streamdown:';

type MarkdownImageProps = ComponentProps<'img'> & { node?: unknown };

function parseAddress(src: string): URL | null {
	try {
		return new URL(src, document.baseURI);
	} catch {
		return null;
	}
}

/**
 * Whether an image may load as soon as the answer is shown: one this app serves, or one carried in the answer itself.
 *
 * Any other address is a request to someone else's server, and the address can hold whatever the model was reading. An
 * answer is written from tasks, documents and pages other people wrote, so it must not send one without the user.
 */
export function loadsWithoutAsking(address: URL): boolean {
	const isInline = address.protocol === 'data:' || address.protocol === 'blob:';
	return isInline || address.origin === window.location.origin;
}

/** An image of an answer. One from another site is shown once the user asks for it, and names that site first. */
export function MarkdownImage({ src, alt, node: _node, ...props }: MarkdownImageProps) {
	const [requested, setRequested] = useState(false);

	const address = typeof src === 'string' && src ? parseAddress(src) : null;
	if (!address || address.protocol === UNFINISHED_IMAGE_SCHEME) {
		return alt ? <span>{alt}</span> : null;
	}

	if (requested || loadsWithoutAsking(address)) {
		const imageStyle: CSSProperties = { maxWidth: '100%', borderRadius: 8 };
		return <img {...props} src={src} alt={alt ?? ''} style={imageStyle} referrerPolicy="no-referrer" />;
	}

	const buttonStyle: CSSProperties = {
		padding: '4px 10px',
		border: `1px solid ${chatTheme.border}`,
		borderRadius: chatTheme.controlRadius,
		backgroundColor: 'transparent',
		color: chatTheme.textPrimary,
		fontFamily: chatTheme.fontFamily,
		fontSize: chatTheme.fontSizeSmall,
		textAlign: 'left',
		cursor: 'pointer'
	};
	const description = alt ? `: ${alt}` : '';
	return (
		<button type="button" style={buttonStyle} title={address.href} onClick={() => setRequested(true)}>
			{`Show image from ${address.host}${description}`}
		</button>
	);
}

/** A `<source>` loads its own address, whatever the image beside it does. The image alone is enough in a chat. */
export function MarkdownSource() {
	return null;
}
