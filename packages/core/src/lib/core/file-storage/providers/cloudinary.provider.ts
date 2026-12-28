import { Request } from 'express';
import * as multer from 'multer';
import { join } from 'node:path';
import { URL } from 'node:url';
import * as streamifier from 'streamifier';
import axios from 'axios';
import { UploadApiErrorResponse, UploadApiOptions, UploadApiResponse, v2 as cloudinaryV2 } from 'cloudinary';
import { CloudinaryStorage, Options as CloudinaryStorageOptions } from 'multer-storage-cloudinary';
import { ICloudinaryConfig } from '@gauzy/common';
import { environment } from '@gauzy/config';
import { FileStorageOption, FileStorageProviderEnum, FileSystem, UploadedFile } from '@gauzy/contracts';
import { ensureHttpPrefix, isNotEmpty, trimIfNotEmpty } from '@gauzy/utils';
import { Logger } from '@nestjs/common';
import { Provider } from './provider';
import { RequestContext } from './../../../core/context';
import { toSafeStorageExtension } from '../helpers/upload-security';
import { refusalForStorageEndpoint, tenantStorageHttpsAgent } from '../storage-endpoint-policy';
import { defaultStoredFileName } from '../helpers/stored-file-name';

// Retrieve Cloudinary configuration from the environment
const { cloudinary } = environment;

/**
 * The multer storage engine, deleting on the account it uploads to.
 *
 * When the rest of a form is refused, multer removes the files it has already stored. The base class sends that delete
 * without an account, so the SDK would use whatever configuration the process holds.
 */
class CloudinaryAccountStorage extends CloudinaryStorage {
	constructor(
		private readonly accountOf: (req: Request) => UploadApiOptions,
		options: CloudinaryStorageOptions
	) {
		super(options);
	}

	_removeFile(req: Request, file: Express.Multer.File, callback: (error: Error) => void): void {
		cloudinaryV2.uploader.destroy(file.filename, { ...this.accountOf(req), invalidate: true }, callback);
	}
}

export class CloudinaryProvider extends Provider<CloudinaryProvider> {
	public readonly name = FileStorageProviderEnum.CLOUDINARY;
	private readonly logger = new Logger(CloudinaryProvider.name);
	private readonly detailedLoggingEnabled = false;
	public instance: CloudinaryProvider;
	public config: ICloudinaryConfig & FileSystem;
	public defaultConfig: ICloudinaryConfig & FileSystem;

	constructor() {
		super();
		void this.initConfig();
	}

	/**
	 * Initializes the configuration asynchronously.
	 */
	private async initConfig(): Promise<void> {
		this.defaultConfig = {
			rootPath: '',
			baseUrl: cloudinary?.delivery_url ?? '',
			cloud_name: cloudinary?.cloud_name ?? '',
			api_key: cloudinary?.api_key ?? '',
			api_secret: cloudinary?.api_secret ?? '',
			secure: cloudinary?.secure ?? true // Default to `true` for secure connections
		};
		this.config = { ...this.defaultConfig };
	}

	/**
	 * Get the singleton instance of CloudinaryProvider
	 * @returns {CloudinaryProvider} The singleton instance
	 */
	getProviderInstance(): CloudinaryProvider {
		if (!this.instance) {
			this.instance = new CloudinaryProvider();
		}
		this.setCloudinaryConfiguration();
		return this.instance;
	}

	/**
	 * The account an upload or a delete runs on, as options of that one SDK call: the request tenant's own account,
	 * or the installation's.
	 *
	 * The SDK also holds one configuration for the whole process. It is never set here: every tenant shares it, so a
	 * call would run on the account of whichever request set it last. Call this when the work starts, not in a
	 * callback of it, and pass the result to every SDK call. It holds the API secret: never log it.
	 *
	 * @param request - The request whose tenant settings apply. Default: the current one.
	 * @returns The account's options. Empty when the settings are incomplete: the SDK then reads the account from the
	 * server's `CLOUDINARY_URL`, or refuses the call when there is none.
	 */
	private getAccountOptions(request: Request | null = RequestContext.currentRequest()): UploadApiOptions {
		this.setCloudinaryConfiguration(request);

		// Copied at once: `this.config` is shared, and the next request replaces it.
		const { cloud_name, api_key, api_secret, secure } = this.config;
		if (cloud_name && api_key && api_secret) {
			return { cloud_name, api_key, api_secret, secure };
		}

		// Log a warning if any of the required Cloudinary settings are missing
		this.logger.warn('Missing Cloudinary settings: cloud_name, api_key, or api_secret is not configured');
		return {};
	}

	/**
	 * Sets Cloudinary configuration by updating the existing configuration with values from the current request's tenant settings.
	 * The function uses default values and trims/validates the obtained settings before updating the configuration.
	 *
	 * @param request - The request whose tenant settings apply. Default: the current one.
	 */
	setCloudinaryConfiguration(request: Request | null = RequestContext.currentRequest()): void {
		// Use the default configuration as a starting point. Never the previous request's configuration: the
		// provider is shared, and a tenant without settings of its own would get the last tenant's account.
		this.config = {
			...this.defaultConfig
		};

		try {
			if (request) {
				const settings = request['tenantSettings'];

				if (settings) {
					if (this.detailedLoggingEnabled) {
						this.logger.debug('setCloudinaryConfiguration: applying tenant settings overrides');
					}

					if (trimIfNotEmpty(settings.cloudinary_cloud_name))
						this.config.cloud_name = trimIfNotEmpty(settings.cloudinary_cloud_name);

					if (trimIfNotEmpty(settings.cloudinary_api_key))
						this.config.api_key = trimIfNotEmpty(settings.cloudinary_api_key);

					if (trimIfNotEmpty(settings.cloudinary_api_secret))
						this.config.api_secret = trimIfNotEmpty(settings.cloudinary_api_secret);

					if (isNotEmpty(settings.cloudinary_api_secure)) {
						if (settings.cloudinary_api_secure == 'true') this.config.secure = true;
						else if (settings.cloudinary_api_secure == 'false') this.config.secure = false;
					}

					if (isNotEmpty(settings.cloudinary_delivery_url)) {
						// The API reads files from it: a tenant URL that points at a private network is not used.
						const refusal = refusalForStorageEndpoint(settings.cloudinary_delivery_url);
						if (refusal) {
							this.logger.warn(
								`setCloudinaryConfiguration: tenant cloudinary_delivery_url ignored. ${refusal}`
							);
						} else {
							// Read as the refusal check reads it (and as the Wasabi and DigitalOcean providers read their
							// service URL): `https://` when no scheme is given. A scheme-less value used to throw here, and
							// the tenant's URLs then used the deployment's delivery host.
							this.config.baseUrl = new URL(
								ensureHttpPrefix(String(settings.cloudinary_delivery_url).trim())
							).toString();
						}
					}
				}
			}
		} catch (error) {
			this.logger.error('Error while setting Cloudinary configuration. Default configuration will be used');
		}
	}

	/**
	 * Multer storage engine handler for Cloudinary.
	 *
	 * @param options - File storage options, including destination, filename, and prefix
	 * @returns multer.StorageEngine - Configured Cloudinary storage engine
	 */
	handler(options: FileStorageOption): multer.StorageEngine {
		const { dest, filename, prefix = 'file' } = options;

		try {
			// The account of the request this engine is built for. An engine built while the routes are declared
			// (the data import) belongs to no request: it reads the settings of the request that brings each file.
			const request = RequestContext.currentRequest();
			const account = this.getAccountOptions(request);
			const accountOf = (req: Request) => (request ? account : this.getAccountOptions(req));

			return new CloudinaryAccountStorage(accountOf, {
				cloudinary: cloudinaryV2,
				params: (req: Request, file: Express.Multer.File) => {
					// Extract file format from original name
					const format = file.originalname.split('.').pop();

					// Determine destination path (string or function)
					const destination = dest instanceof Function ? dest(file) : dest;

					// Convert destination to folder format and replace backslashes with forward slashes
					const folder = join(destination).replace(/\\/g, '/');

					// Determine the public_id (name) of the uploaded file
					let public_id: string;
					if (filename) {
						public_id = typeof filename === 'string' ? filename : filename(file, format);
					} else {
						public_id = defaultStoredFileName(prefix);
					}

					// Neutralize the DELIVERED format too, not just the object name.
					//
					// `format` comes from the client's filename, and Cloudinary publishes the asset
					// under it — so an upload whose public_id was mapped to `.bin` was still served as
					// an active `.html`/`.svg` resource from the CDN, which is the sink the stored-name
					// mapping exists to close (GHSA-p334-cm7f-php5). An empty result means "no usable
					// extension"; Cloudinary must then infer it rather than receive an empty string.
					const safeFormat = toSafeStorageExtension(format) || undefined;

					// Return Cloudinary parameters
					return {
						...accountOf(req),
						public_id,
						folder,
						format: safeFormat
					};
				}
			});
		} catch (error) {
			this.logger.error(`Error while creating ${FileStorageProviderEnum.CLOUDINARY} storage engine`);
			return null;
		}
	}

	/**
	 * Generates a complete URL for a file based on the provided file URL.
	 *
	 * @param fileURL - The file URL to generate a complete URL for
	 * @returns Promise<string | null> - A promise resolving to the complete URL or null if input is invalid
	 */
	public async url(fileURL: string): Promise<string | null> {
		// If fileURL is null or starts with 'http', assume it's already a complete URL
		if (!fileURL || fileURL.startsWith('http')) {
			return fileURL;
		}

		// The instance `FileStorage` hands out is shared by every tenant: read the request tenant's settings first
		this.setCloudinaryConfiguration();

		// Construct a new URL using the Cloudinary configuration
		return new URL(join(this.config.cloud_name, fileURL), this.config.baseUrl).toString();
	}

	/**
	 * Generates a complete path or URL for a file based on the provided file path.
	 *
	 * @param filePath - The file path to generate a complete path or URL for
	 * @returns string | null - The complete path or URL, or null if the input is invalid
	 */
	public path(filePath: string): string | null {
		if (!filePath) {
			return null;
		}

		// If filePath starts with 'http', assume it's already a complete URL
		if (filePath.startsWith('http')) {
			return filePath;
		}

		try {
			// The instance `FileStorage` hands out is shared by every tenant: read the request tenant's settings first
			this.setCloudinaryConfiguration();

			// Attempt to construct a new URL using the Cloudinary configuration
			return new URL(join(this.config.cloud_name, filePath), this.config.baseUrl).toString();
		} catch (error) {
			this.logger.error(`Error constructing URL for file path: ${filePath}`);
			return null;
		}
	}

	/**
	 * Retrieves a file from Cloudinary and returns it as a Buffer.
	 *
	 * @param file - The file identifier
	 * @returns Promise<Buffer | any> - A promise resolving to the file content as a Buffer, or any if an error occurs
	 */
	async getFile(file: string): Promise<Buffer | any> {
		try {
			// Get the complete URL for the file, from the current tenant's configuration
			this.setCloudinaryConfiguration();
			const URL = await this.url(file);

			// The delivery URL may be the tenant's, and a key that is already a URL is fetched as is: the request
			// goes only to a public host (checked here, and again for the address the connection resolves to),
			// and a redirect is not followed.
			const refusal = refusalForStorageEndpoint(URL);
			if (refusal) {
				this.logger.warn(`getFile: Cloudinary file URL refused. ${refusal}`);
				return null;
			}

			// Fetch the file content from Cloudinary using axios
			const httpsAgent = tenantStorageHttpsAgent();
			const response = await axios.get(URL, {
				responseType: 'arraybuffer',
				...(httpsAgent ? { httpsAgent, maxRedirects: 0 } : {})
			});

			// Convert the response data to a Buffer
			const fileBuffer = Buffer.from(response.data, 'utf-8');

			return fileBuffer;
		} catch (error) {
			this.logger.error('Error while retrieving Cloudinary image from server');
			// Return any value to indicate an error occurred
			return null;
		}
	}

	/**
	 * Uploads a file to Cloudinary and returns information about the uploaded file.
	 *
	 * @param file - The file to be uploaded
	 * @param path - The destination path for the uploaded file (default: '')
	 * @returns Promise<UploadedFile> - A promise resolving to information about the uploaded file
	 */
	async putFile(file: any, path: string = ''): Promise<UploadedFile> {
		const account = this.getAccountOptions();

		return new Promise((resolve, reject) => {
			// A string or function that determines the destination image path for uploaded.
			const public_id = join(path).replace(/\\/g, '/');

			// Create an upload stream to Cloudinary
			const stream = cloudinaryV2.uploader.upload_stream(
				{ ...account, public_id },
				(error: UploadApiErrorResponse, result: UploadApiResponse) => {
					if (error) {
						// Reject the promise with the error if the upload fails
						reject(error);
					} else {
						// Resolve the promise with information about the uploaded file
						const uploadedFile = {
							key: result.public_id,
							size: result.bytes,
							filename: result.public_id,
							url: result.url,
							path: result.secure_url
						};
						resolve(uploadedFile as any);
					}
				}
			);

			// Pipe the file content to the upload stream
			streamifier.createReadStream(file).pipe(stream);
		});
	}

	/**
	 * Deletes a file from Cloudinary.
	 *
	 * @param file - The identifier of the file to delete
	 * @returns Promise<void> - A promise indicating the success or failure of the deletion operation
	 */
	async deleteFile(file: string): Promise<void> {
		const account = this.getAccountOptions();

		return new Promise((resolve, reject) => {
			// Use the Cloudinary v2 SDK for better compatibility and features
			cloudinaryV2.uploader.destroy(file, account, (error: any, result: any) => {
				if (error) {
					// Reject the promise with the error if deletion fails
					reject(error);
				} else {
					// Resolve the promise if deletion is successful
					resolve(result);
				}
			});
		});
	}

	/**
	 * Map uploaded file for cloudinary provider
	 *
	 * @param file
	 * @returns
	 */
	public async mapUploadedFile(file: any): Promise<UploadedFile> {
		if (isNotEmpty(file.filename)) {
			const filename = file.filename;
			file.key = filename;

			const originalname = filename.split('/').pop();
			file.filename = originalname;
		}

		return file;
	}
}
