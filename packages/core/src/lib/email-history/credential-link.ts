import { OPAQUE_EXPORT_MASK } from '../export-import/export-redact.decorator';

/** The value of a link parameter that lets its holder in, as written in a URL or escaped in HTML. */
const LINK_CREDENTIAL = /[?&;](?:token|code)(?:=|&#x3D;|&#61;)([^&"'<>\s#]+)/gi;

/**
 * The body of an email without the credentials its links carry, such as an invitation's token. A code the link carries
 * is masked wherever the body repeats it, since an invitation also shows its code as text.
 *
 * @param content - The body of the email.
 */
export function maskLinkCredentials(content: string): string {
	const credentials = [...content.matchAll(LINK_CREDENTIAL)].map(([, credential]) => credential);
	return credentials.reduce((masked, credential) => masked.split(credential).join(OPAQUE_EXPORT_MASK), content);
}
