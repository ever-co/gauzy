/** A labelled figure in the summary at the top of the PDF. */
export interface ITimeLimitPrintFigure {
	label: string;
	value: string;
	/** A smaller line under the value, such as the comparison with the period before. */
	sub?: string | null;
	/** Drawn in the warning colour: the time over the limit. */
	alert?: boolean;
}

/** A table cell: plain text, or text with a smaller second line. */
export type TimeLimitPrintCell =
	| string
	| {
			text: string;
			/** A smaller, muted second line, such as an entry's notes. */
			sub?: string | null;
			/** Bold, for a value that stands out: a low activity. */
			strong?: boolean;
	  };

export interface ITimeLimitPrintColumn {
	label: string;
	/** Figures read down the column: aligned to the end, in lining digits. */
	numeric?: boolean;
}

export interface ITimeLimitPrintTable {
	title: string;
	caption?: string | null;
	columns: ITimeLimitPrintColumn[];
	rows: TimeLimitPrintCell[][];
}

/** Everything the PDF of one time limit line shows, already translated and formatted. */
export interface ITimeLimitPrintDocument {
	lang: string;
	rtl: boolean;
	/** The page title, which browsers also offer as the PDF's file name. */
	title: string;
	organization: string | null;
	printedOn: string;
	heading: string;
	period: string;
	/** Plain lines said before the figures, such as how far over the limit the line is. */
	notes: string[];
	figures: ITimeLimitPrintFigure[];
	secondaryFigures: ITimeLimitPrintFigure[];
	tables: ITimeLimitPrintTable[];
}

/**
 * Opens the browser's print dialog on a print-only page of one time limit line, where it can be saved as a PDF or
 * printed. The page is written into a hidden frame, so the app behind is never re-laid out for print.
 *
 * @returns `false` when the frame could not be written.
 */
export function printTimeLimitDetails(document_: ITimeLimitPrintDocument): boolean {
	const frame = document.createElement('iframe');
	// Off-screen rather than `display: none`: a frame without a box does not always lay out, and a document that is
	// not laid out prints blank in some browsers.
	frame.setAttribute('aria-hidden', 'true');
	frame.style.position = 'fixed';
	frame.style.right = '0';
	frame.style.bottom = '0';
	frame.style.width = '0';
	frame.style.height = '0';
	frame.style.border = '0';
	frame.style.visibility = 'hidden';
	document.body.appendChild(frame);

	const doc = frame.contentDocument;
	if (!doc) {
		frame.remove();
		return false;
	}
	doc.open();
	doc.write(printDocument(document_));
	doc.close();

	const run = () => {
		try {
			frame.contentWindow?.focus();
			frame.contentWindow?.print();
		} finally {
			// One browser's print dialog holds the tab until it closes, another's does not: a delay is the one way
			// that works in both to know the dialog has taken the frame.
			setTimeout(() => frame.remove(), 1000);
		}
	};
	// A document written at once may already be loaded.
	if (doc.readyState === 'complete') setTimeout(run);
	else frame.onload = run;
	return true;
}

/** The page as a whole HTML document. Every value is escaped: names, tasks and notes are typed by people. */
function printDocument(page: ITimeLimitPrintDocument): string {
	const figures = (items: ITimeLimitPrintFigure[]) =>
		items.length
			? `<div class="figures">${items
					.map(
						(figure) => `<div class="figure">
		<div class="figure-label">${escape(figure.label)}</div>
		<div class="figure-value${figure.alert ? ' alert' : ''}">${escape(figure.value)}</div>
		${figure.sub ? `<div class="figure-sub">${escape(figure.sub)}</div>` : ''}
	</div>`
					)
					.join('')}</div>`
			: '';

	const cell = (value: TimeLimitPrintCell, column: ITimeLimitPrintColumn) => {
		const item = typeof value === 'string' ? { text: value } : value;
		const classes = [column.numeric ? 'num' : '', item.strong ? 'strong' : ''].filter(Boolean).join(' ');
		return `<td${classes ? ` class="${classes}"` : ''}>${escape(item.text)}${
			item.sub ? `<div class="cell-sub">${escape(item.sub)}</div>` : ''
		}</td>`;
	};

	const tables = page.tables
		.filter((table) => table.rows.length)
		.map(
			(table) => `<section>
	<div class="section-head">
		<h2>${escape(table.title)}</h2>
		${table.caption ? `<span class="caption">${escape(table.caption)}</span>` : ''}
	</div>
	<table>
		<thead><tr>${table.columns
			.map((column) => `<th${column.numeric ? ' class="num"' : ''}>${escape(column.label)}</th>`)
			.join('')}</tr></thead>
		<tbody>${table.rows
			.map((row) => `<tr>${row.map((value, index) => cell(value, table.columns[index] ?? { label: '' })).join('')}</tr>`)
			.join('')}</tbody>
	</table>
</section>`
		)
		.join('');

	return `<!doctype html>
<html lang="${escape(page.lang)}" dir="${page.rtl ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<title>${escape(page.title)}</title>
<style>
	@page { margin: 14mm; }
	* { box-sizing: border-box; }
	body { margin: 0; font: 9pt/1.45 -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1a1a1f; }
	header { display: flex; justify-content: space-between; align-items: baseline; gap: 8mm;
		padding-bottom: 3mm; border-bottom: 1px solid #d9d9de; margin-bottom: 5mm; }
	.org { font-size: 11pt; font-weight: 600; }
	.printed { font-size: 8pt; color: #5c5c66; text-align: end; }
	h1 { font-size: 13pt; margin: 0; }
	.period { color: #5c5c66; margin: 0.5mm 0 4mm; }
	.note { margin: 0 0 3mm; font-weight: 600; color: #b42318; }
	.figures { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border: 1px solid #d9d9de;
		border-radius: 2mm; margin-bottom: 3mm; }
	.figure { padding: 2.5mm 3mm; border-inline-start: 1px solid #ececf0; }
	.figure:first-child { border-inline-start: none; }
	.figure-label { font-size: 7.5pt; color: #5c5c66; }
	.figure-value { font-size: 11pt; font-weight: 600; font-variant-numeric: tabular-nums; }
	.figure-value.alert { color: #b42318; }
	.figure-sub { font-size: 7.5pt; color: #5c5c66; font-variant-numeric: tabular-nums; }
	section { margin-top: 6mm; }
	.section-head { display: flex; justify-content: space-between; align-items: baseline; gap: 6mm; margin-bottom: 1.5mm; }
	h2 { font-size: 10pt; margin: 0; break-after: avoid; }
	.caption { font-size: 7.5pt; color: #5c5c66; }
	table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
	thead { display: table-header-group; }
	tr { break-inside: avoid; }
	th { font-size: 7.5pt; font-weight: 500; color: #5c5c66; text-align: start; padding: 1.4mm 2mm;
		border-bottom: 1px solid #d9d9de; }
	td { padding: 1.4mm 2mm; border-bottom: 1px solid #ececf0; vertical-align: top; }
	.num { text-align: end; white-space: nowrap; }
	.strong { font-weight: 700; color: #b54708; }
	.cell-sub { font-size: 7.5pt; color: #5c5c66; font-weight: 400; white-space: pre-wrap; }
</style>
</head>
<body>
<header>
	<div class="org">${escape(page.organization || '')}</div>
	<div class="printed">${escape(page.printedOn)}</div>
</header>
<h1>${escape(page.heading)}</h1>
<p class="period">${escape(page.period)}</p>
${page.notes.map((note) => `<p class="note">${escape(note)}</p>`).join('')}
${figures(page.figures)}
${figures(page.secondaryFigures)}
${tables}
</body>
</html>`;
}

function escape(value: unknown): string {
	return String(value ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}
