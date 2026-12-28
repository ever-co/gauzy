import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { pathToFileURL } from 'url';
import { MessageChannel, MessagePort, Worker } from 'worker_threads';
import { DocsPermanentError, DocsTransientError } from '../errors';

/** How many PDFs are parsed in a thread at once. The next ones wait for their turn. */
export const PDF_THREAD_LIMIT = 2;

/** How long a thread may take to start before the PDF is parsed without one. */
export const PDF_THREAD_START_LIMIT_MS = 60_000;

/** How much unpacked data one thread may hold. The content of a real page takes a few megabytes. */
export const PDF_THREAD_MEMORY_LIMIT = 1024 * 1024 * 1024;

const MEMORY_CHECK_INTERVAL_MS = 250;

/** How long the running threads may go on once the server shuts down. */
export const PDF_THREAD_SHUTDOWN_LIMIT_MS = 10_000;

/**
 * What runs in the thread: the parsing half of pdf.js, at its end of a message port.
 *
 * It is not a file of its own because every build keeps those elsewhere: the sources run as TypeScript, the package
 * is compiled, the API can be bundled and the desktop apps are packed into an archive. pdf.js is the one file it
 * needs, and that one is given by its full path.
 */
const THREAD_SCRIPT = `
const { parentPort, workerData } = require('worker_threads');
import(workerData.parserUrl).then(({ WorkerMessageHandler }) => {
	WorkerMessageHandler.initializeFromPort(workerData.port);
	workerData.port.start();
	parentPort.postMessage('started');
});
`;

/** What pdf.js knows its parsing half by. */
export interface IPdfWorker {
	destroy(): void;
}

/** One copy of pdf.js: its two halves only work together when they are of the same copy. */
export interface IPdfjsCopy {
	PDFWorker: { create(options: { port: MessagePort }): IPdfWorker };
	/** The file of its parsing half. */
	parserPath: string;
}

/** The parsing half of pdf.js in a thread of its own, for one document. */
export interface IPdfThread {
	/** The `worker` option of pdf.js's `getDocument`. */
	readonly worker: IPdfWorker;
	/** Tells when the thread ended before it was closed: whatever it was asked stays without an answer. */
	onEnd(listener: (error: Error) => void): void;
	/** Ends the thread, whatever it is doing. */
	close(): void;
}

class PdfThread implements IPdfThread {
	public worker: IPdfWorker;
	private readonly thread: Worker;
	private readonly port: MessagePort;
	private error?: Error;
	private listener?: (error: Error) => void;
	private memoryCheck?: NodeJS.Timeout;

	/**
	 * @param pdfjs The copy of pdf.js.
	 * @param onExit Called when the thread is gone.
	 */
	constructor(
		private readonly pdfjs: IPdfjsCopy,
		private readonly onExit: () => void
	) {
		const { port1, port2 } = new MessageChannel();
		this.port = port1;
		this.thread = new Worker(THREAD_SCRIPT, {
			eval: true,
			workerData: { parserUrl: pathToFileURL(pdfjs.parserPath).href, port: port2 },
			transferList: [port2],
			// The start options and the environment are for the server, not for what reads an uploaded file.
			execArgv: [],
			env: {}
		});
		this.thread.on('error', (error: Error) => this.end(error));
		this.thread.on('exit', () => this.end(new Error('The thread ended.')));
	}

	/** Waits for the parser and connects pdf.js to it. */
	async connect(): Promise<void> {
		let timer: NodeJS.Timeout;
		const started = new Promise<void>((resolve, reject) => {
			timer = setTimeout(
				() => reject(new Error('The thread takes too long to start.')),
				PDF_THREAD_START_LIMIT_MS
			);
			this.thread.once('message', () => resolve());
			this.onEnd(reject);
		});
		await started.finally(() => clearTimeout(timer));

		this.worker = this.pdfjs.PDFWorker.create({ port: this.port });
		this.port.start();
		this.memoryCheck = setInterval(() => this.checkMemory(), MEMORY_CHECK_INTERVAL_MS);
	}

	onEnd(listener: (error: Error) => void): void {
		this.listener = listener;
		if (this.error) {
			listener(this.error);
		}
	}

	end(error: Error): void {
		if (this.error) {
			return;
		}
		this.error = error;
		clearInterval(this.memoryCheck);
		this.listener?.(error);
		this.worker?.destroy();
		this.port.close();
		this.thread.terminate().then(this.onExit, this.onExit);
	}

	close(): void {
		this.listener = undefined;
		this.end(new Error('The thread was closed.'));
	}

	/** The `resourceLimits` of a thread do not count unpacked data, which is kept outside its heap. */
	private checkMemory(): void {
		this.thread.getHeapStatistics().then(
			({ external_memory }) => {
				if (external_memory > PDF_THREAD_MEMORY_LIMIT) {
					this.end(new DocsPermanentError('This PDF needs too much memory to read.'));
				}
			},
			() => undefined
		);
	}
}

/**
 * Gives PDFs a thread to be parsed in.
 *
 * pdf.js unpacks the content of a page in one go, and a few kilobytes can unpack to gigabytes. In the thread of the
 * server nothing else runs meanwhile, not even the timer that is to stop it. A thread of its own can be ended.
 */
@Injectable()
export class PdfThreadsService implements OnApplicationShutdown {
	private readonly logger = new Logger(PdfThreadsService.name);
	private readonly threads = new Set<PdfThread>();
	private readonly waiting: (() => void)[] = [];
	private turnsTaken = 0;
	private isShutDown = false;
	private hasWarned = false;

	/**
	 * Starts a thread, when fewer than {@link PDF_THREAD_LIMIT} are running.
	 *
	 * @param locatePdfjs Finds the copy of pdf.js that reads the document.
	 * @returns The thread, or `null` when this build cannot start one: the PDF is then parsed without it.
	 * @throws DocsTransientError when the server is shutting down.
	 */
	async open(locatePdfjs: () => IPdfjsCopy): Promise<IPdfThread | null> {
		await this.takeTurn();

		let thread: PdfThread | undefined;
		try {
			this.assertRunning();
			thread = this.start(locatePdfjs());
			await thread.connect();
			return thread;
		} catch (error) {
			if (thread) {
				thread.close();
			} else {
				this.passTurn();
			}
			this.assertRunning();
			this.warnOnce(error as Error);
			return null;
		}
	}

	/**
	 * Ends the threads that are still running a little later: the queue closes after this and waits for its running
	 * jobs, so most of them finish as usual. The others are tried again.
	 */
	onApplicationShutdown(_signal?: string, limitMs = PDF_THREAD_SHUTDOWN_LIMIT_MS): void {
		const timer = setTimeout(() => {
			this.isShutDown = true;
			for (const thread of this.threads) {
				thread.end(shutdownError());
			}
		}, limitMs);
		timer.unref();
	}

	private start(pdfjs: IPdfjsCopy): PdfThread {
		const thread = new PdfThread(pdfjs, () => {
			this.threads.delete(thread);
			this.passTurn();
		});
		this.threads.add(thread);
		return thread;
	}

	private async takeTurn(): Promise<void> {
		if (this.turnsTaken < PDF_THREAD_LIMIT) {
			this.turnsTaken++;
			return;
		}
		await new Promise<void>((resolve) => this.waiting.push(resolve));
	}

	private passTurn(): void {
		const next = this.waiting.shift();
		if (next) {
			next();
			return;
		}
		this.turnsTaken--;
	}

	private assertRunning(): void {
		if (this.isShutDown) {
			throw shutdownError();
		}
	}

	private warnOnce(error: Error): void {
		if (this.hasWarned) {
			return;
		}
		this.hasWarned = true;
		this.logger.warn(`PDFs are parsed without a thread of their own, which could not start: ${error.message}`);
	}
}

const shutdownError = () => new DocsTransientError('The server is shutting down.');
