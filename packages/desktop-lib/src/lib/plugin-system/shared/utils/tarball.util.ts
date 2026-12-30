import { logger } from '@gauzy/desktop-core';
import { createReadStream, createWriteStream } from 'fs';
import * as fs from 'fs/promises';
import * as https from 'https';
import * as path from 'path';
import { pipeline } from 'stream';
import * as tar from 'tar';
import { promisify } from 'util';
import { IntegrityCheck } from './integrity.util';

const pipe = promisify(pipeline);

export class TarballUtil {
	constructor(private readonly options: https.RequestOptions) { }
	// Downloads the tarball with retry logic
	private async retryDownloadTarball(tarballUrl: string, tarballPath: string, retries: number = 3): Promise<void> {
		for (let attempt = 1; attempt <= retries; attempt++) {
			try {
				await this.downloadTarball(tarballUrl, tarballPath);
				return; // If download succeeds, exit the loop
			} catch (error) {
				logger.warn(`Attempt ${attempt} to download tarball failed: ${error.message}`);
				if (attempt === retries) {
					throw new Error(`Failed to download after ${retries} attempts.`);
				}
				await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
			}
		}
	}

	// Actual tarball download logic
	public async downloadTarball(tarballUrl: string, tarballPath: string): Promise<void> {
		const directoryPath = path.dirname(tarballPath);
		logger.info('[downloadTarball] Directory::', directoryPath);

		// Ensure the directory exists before writing the file
		await fs.mkdir(directoryPath, { recursive: true });

		return new Promise((resolve, reject) => {
			https
				.get(tarballUrl, this.options, async (response) => {
					if (response.statusCode !== 200) {
						return reject(new Error(`Failed to download tarball, status code: ${response.statusCode}`));
					}
					const fileStream = createWriteStream(tarballPath);

					try {
						// Use pipeline for better stream handling and error capturing
						await pipe(response, fileStream);
						resolve();
					} catch (error) {
						reject(new Error(`Error writing tarball to disk: ${error.message}`));
					}
				})
				.on('error', (err) => {
					reject(new Error(`Error downloading tarball: ${err.message}`));
				});
		});
	}

	// Extracts the tarball after downloading. tar 8 has no stream API: `extract()` reads the file itself and its
	// promise settles once every entry is written; `onEntry` sees each entry before it is written.
	public async extractTarball(pathToTarball: string, extractDir: string): Promise<string> {
		let rootDir: string | null = null;

		try {
			await tar.extract({
				file: pathToTarball,
				cwd: extractDir,
				onEntry: (entry) => {
					if (!rootDir) {
						rootDir = TarballUtil.topLevelDirectory(entry.path);
					}
				}
			});
		} catch (err) {
			logger.error(`Error extracting tarball: ${err.message}`);
			throw err;
		}

		if (!rootDir) {
			throw new Error('No root directory found in tarball.');
		}

		logger.info(`✔ Tarball extracted to ${extractDir}`);
		return path.join(extractDir, rootDir);
	}

	/**
	 * The first part of an archive entry's path, as tar writes it. `onEntry` sees the path before tar's checks, so
	 * apply them here the way tar 8's `Unpack` does, on every platform:
	 * - tar strips each absolute root (`/`, `C:`, `C:/`, `//?/C:/`) and extracts the rest;
	 * - tar refuses an entry with a `..` part (there it reads `\` as a separator too), so that entry names nothing;
	 * - otherwise archive paths use `/` (`\` is an ordinary character in a member name); skip empty and `.` parts.
	 */
	private static topLevelDirectory(entryPath: string | undefined): string | null {
		let rest = entryPath ?? '';
		for (let root = path.win32.parse(rest).root; root; root = path.win32.parse(rest).root) {
			// Windows reads `//x/y/` as the root of `//x/y/z`: tar removes only the first slash, but all of `//?/c:/`.
			rest = rest.slice(rest.charAt(0) === '/' && rest.slice(0, 4) !== '//?/' ? 1 : root.length);
		}
		if (rest.replace(/\\/g, '/').split('/').includes('..')) {
			return null;
		}
		return rest.split('/').find((part) => part !== '' && part !== '.') ?? null;
	}

	// Refuses a tarball that is not the one its registry describes, before anything is extracted
	private async verifyIntegrity(tarballPath: string, integrity?: string): Promise<void> {
		const integrityCheck = new IntegrityCheck(integrity);
		if (!integrityCheck.isEnforced) {
			return;
		}
		try {
			for await (const chunk of createReadStream(tarballPath)) {
				integrityCheck.update(chunk);
			}
			integrityCheck.verify();
		} catch (error) {
			await fs.rm(tarballPath, { force: true });
			throw error;
		}
	}

	// Full download and extraction process
	public async downloadAndExtract(tarballUrl: string, extractDir: string, integrity?: string): Promise<string> {
		const tarballPath = path.join(extractDir, path.basename(tarballUrl));

		// Retry download logic
		await this.retryDownloadTarball(tarballUrl, tarballPath, 3);
		logger.info(`✔ Tarball downloaded successfully to ${tarballPath}`);

		await this.verifyIntegrity(tarballPath, integrity);

		// Extract the tarball
		const extractedPath = await this.extractTarball(tarballPath, extractDir);
		logger.info(`✔ Tarball extracted successfully to ${extractedPath}`);

		// Clean up the tarball after successful extraction
		await fs.rm(tarballPath, { recursive: true, force: true });
		logger.info(`✔ Downloaded tarball removed after successful extraction.`);

		return extractedPath;
	}
}
