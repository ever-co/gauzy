/** How many times over the text of a part may be read: tables inside tables are read again at each level. */
const READS_PER_CHARACTER = 8;

/**
 * How far an extractor still has to go through a document.
 *
 * A small file can show one text many times (repeated cells and rows, shapes and tables inside each other), and each
 * showing is a copy. Twice the text that is kept is always past the cut `capMarkdown` makes, so an extractor stops
 * there: what is kept stays the same. The text read is counted too, because white space is read and never kept.
 */
export class TextBudget {
	private readonly writeLimit: number;
	private written = 0;
	private readLimit = 0;
	private read = 0;

	/**
	 * @param maxChars How much text is kept; without it everything is rendered.
	 */
	constructor(maxChars?: number) {
		this.writeLimit = 2 * (maxChars || Number.POSITIVE_INFINITY);
	}

	/** Lets the text of one more part of the file be read. */
	open(part: string): string {
		this.readLimit += READS_PER_CHARACTER * part.length;
		return part;
	}

	/** Counts text read from the file. */
	took(text: string): string {
		this.read += text.length;
		return text;
	}

	/** Counts text that was rendered. */
	wrote(text: string): string {
		this.written += text.length;
		return text;
	}

	/** How many characters may still be rendered. */
	get left(): number {
		return this.writeLimit - this.written;
	}

	/** Whether the text was read over more often than any real nesting asks for. */
	get isReadOut(): boolean {
		return this.read > this.readLimit;
	}

	/** Whether nothing that follows can be kept. */
	get isSpent(): boolean {
		return this.left < 0 || this.isReadOut;
	}
}
