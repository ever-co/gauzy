import * as express from 'express';
import { Express } from 'express';
import { Server } from 'http';
import { ILocalServer } from '../interfaces';

export class StaticServer implements ILocalServer {
	private readonly _app: Express;
	private _port: number;
	protected _isRunning: boolean;
	private _server: Server;

	protected constructor() {
		this._app = express();
		this._port = 80;
		this._isRunning = false;
	}

	public kill() {
		if (this.running) this.stop();
	}

	public start(): void {
		this._server = this._app.listen(this._port, this.host, () => {
			console.log(`⚡️[server]: Server is running at https://localhost:${this._port} 🚀`);
			this._isRunning = true;
		});
	}

	public stop(): void {
		this._server.close((error: Error) => {
			if (error) {
				console.log('[Error close server]', error);
			} else {
				console.log('🙅‍♂️[server]: Server is stopped');
				this._isRunning = false;
			}
		});
	}

	public get running(): boolean {
		return this._isRunning;
	}

	/** The address to listen on; every interface when undefined. */
	protected get host(): string | undefined {
		return undefined;
	}

	protected get app(): Express {
		return this._app;
	}

	public get port(): number {
		return this._port;
	}

	public set port(value: number) {
		this._port = value;
	}

	protected get server(): Server {
		return this._server;
	}

	protected set server(value: Server) {
		this._server = value;
	}
}
