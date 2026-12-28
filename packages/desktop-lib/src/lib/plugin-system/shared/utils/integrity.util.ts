import { createHash, Hash } from 'node:crypto';

/** The algorithms of Subresource Integrity, strongest first. */
const ALGORITHMS = ['sha512', 'sha384', 'sha256'] as const;

/**
 * Compares downloaded bytes with the integrity value published for them: one or more `<algorithm>-<base64>` hashes
 * separated by spaces, of which the strongest algorithm counts, as browsers and npm read it.
 *
 * Nothing is compared when no value is published, or when it holds no hash of a known algorithm.
 */
export class IntegrityCheck {
	private readonly expected: string[] = [];
	private readonly hash: Hash | null = null;

	constructor(integrity?: string | null) {
		const published = (integrity ?? '').trim().split(/\s+/);
		for (const algorithm of ALGORITHMS) {
			const prefix = `${algorithm}-`;
			const hashes = published.filter((entry) => entry.startsWith(prefix));
			if (hashes.length > 0) {
				this.expected = hashes.map((entry) => IntegrityCheck.normalize(entry.slice(prefix.length)));
				this.hash = createHash(algorithm);
				return;
			}
		}
	}

	/** Whether a known hash was published, so that {@link verify} compares something. */
	public get isEnforced(): boolean {
		return this.hash !== null;
	}

	/** Adds the next bytes of the download. */
	public update(chunk: Buffer): void {
		this.hash?.update(chunk);
	}

	/**
	 * Call once, after the last byte.
	 *
	 * @throws Error when the bytes are not the published ones.
	 */
	public verify(): void {
		if (!this.hash) {
			return;
		}
		const actual = IntegrityCheck.normalize(this.hash.digest('base64'));
		if (!this.expected.includes(actual)) {
			throw new Error('The downloaded file does not match its published integrity hash');
		}
	}

	/** A base64 hash without its options (`?…`) and its padding, which publishers write or leave out. */
	private static normalize(hash: string): string {
		return hash.split('?')[0].replace(/=+$/, '');
	}
}
