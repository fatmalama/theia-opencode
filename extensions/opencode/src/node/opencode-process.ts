import {
    client, ClientConnection, methods, ndJsonStream, PROTOCOL_VERSION, RequestError,
    type AvailableCommand, type ContentBlock, type CreateElicitationResponse, type InitializeResponse, type NewSessionResponse, type PromptResponse,
    type RequestPermissionResponse, type SessionConfigOption
} from '@agentclientprotocol/sdk';
import { ChildProcess, spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { failureOf, OpencodeClient, OpencodeError, OpencodeSession, OpenSessionRequest } from '../common/opencode-protocol.js';

const AUTH_REQUIRED = -32000;
const STDERR_LIMIT = 4000;

export interface OpencodeProcessOptions {
    command: string;
    args?: string[];
    startupTimeout?: number;
}

/** One running `opencode acp`. It serves any number of sessions and is not restarted once it has stopped. */
export class OpencodeProcess {

    /** Rejects with the reason once the process has stopped. */
    readonly stopped: Promise<never>;
    isStopped = false;

    protected readonly child: ChildProcess;
    protected readonly connection: ClientConnection;
    protected readonly sessions = new Map<string, OpencodeSession>();
    /** Commands can be announced before the response that tells us about their session. */
    protected readonly commands = new Map<string, AvailableCommand[]>();
    /** Sessions we created that hold no conversation yet. */
    protected readonly unused = new Set<string>();
    protected readonly turns = new Map<string, Promise<unknown>>();
    /** Open questions to the user, which a cancelled turn has to answer. */
    protected readonly questions = new Map<string, Set<() => void>>();
    protected stderr = '';

    static async start(options: OpencodeProcessOptions, ui: OpencodeClient): Promise<OpencodeProcess> {
        const process = new OpencodeProcess(options, ui);
        try {
            await process.initialize(options.startupTimeout ?? 30_000);
            return process;
        } catch (error) {
            process.kill();
            throw error;
        }
    }

    protected constructor(protected readonly options: OpencodeProcessOptions, protected readonly ui: OpencodeClient) {
        this.child = spawn(options.command, options.args ?? ['acp'], { stdio: ['pipe', 'pipe', 'pipe'] });
        this.child.stderr!.on('data', chunk => this.stderr = (this.stderr + chunk).slice(-STDERR_LIMIT));
        // Writing to a process that just died must not take the whole backend down.
        this.child.stdin!.on('error', () => { });
        this.stopped = new Promise((_, reject) => {
            const stop = (error: Error) => {
                this.isStopped = true;
                reject(error);
            };
            this.child.once('error', (error: NodeJS.ErrnoException) => stop(error.code === 'ENOENT' || error.code === 'EACCES'
                ? OpencodeError(`Could not run "${options.command}".`, 'missing-executable')
                : OpencodeError(`opencode failed to start: ${error.message}`, 'stopped')));
            this.child.once('close', (code, signal) => stop(
                OpencodeError(`opencode stopped (${signal ?? `exit code ${code}`}).${this.stderr ? `\n\n${this.stderr.trim()}` : ''}`, 'stopped')
            ));
        });
        this.stopped.catch(() => { });
        this.connection = this.connect();
    }

    protected connect(): ClientConnection {
        const stream = ndJsonStream(
            Writable.toWeb(this.child.stdin!) as WritableStream<Uint8Array>,
            Readable.toWeb(this.child.stdout!) as unknown as ReadableStream<Uint8Array>
        );
        return client({ name: 'theia-opencode' })
            .onNotification(methods.client.session.update, ({ params }) => {
                const { sessionId, update } = params;
                if (update.sessionUpdate === 'available_commands_update') {
                    this.commands.set(sessionId, update.availableCommands);
                } else if (update.sessionUpdate === 'config_option_update') {
                    const session = this.sessions.get(sessionId);
                    if (session) {
                        session.configOptions = update.configOptions;
                    }
                }
                this.ui.notifyUpdate(params);
            })
            .onRequest(methods.client.session.requestPermission, ({ params }) =>
                this.ask<RequestPermissionResponse>(params.sessionId, this.ui.requestPermission(params), { outcome: { outcome: 'cancelled' } }))
            .onRequest(methods.client.elicitation.create, ({ params }) => {
                const sessionId = 'sessionId' in params && typeof params.sessionId === 'string' ? params.sessionId : '';
                return this.ask<CreateElicitationResponse>(sessionId, this.ui.requestInput(params), { action: 'cancel' });
            })
            .connect(stream);
    }

    /** Waits for the user's answer, or gives `cancelled` if the turn is cancelled first. */
    protected async ask<T>(sessionId: string, answer: Promise<T>, cancelled: T): Promise<T> {
        const open = this.questions.get(sessionId) ?? new Set();
        this.questions.set(sessionId, open);
        let cancel: () => void;
        const cancellation = new Promise<T>(resolve => cancel = () => resolve(cancelled));
        open.add(cancel!);
        try {
            // A lost window cannot answer. Treat that as "no", never as consent.
            return await Promise.race([answer.catch(() => cancelled), cancellation]);
        } finally {
            open.delete(cancel!);
        }
    }

    protected async initialize(timeout: number): Promise<void> {
        let timer: NodeJS.Timeout;
        const expired = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(OpencodeError(`opencode did not respond within ${timeout / 1000} seconds.`, 'stopped')), timeout);
        });
        try {
            const response = await Promise.race<InitializeResponse>([expired, this.run(this.connection.agent.request(methods.agent.initialize, {
                protocolVersion: PROTOCOL_VERSION,
                clientInfo: { name: 'theia-opencode', version: '0.1.0' },
                clientCapabilities: { elicitation: { form: {} } }
            }))]);
            if (response.protocolVersion !== PROTOCOL_VERSION) {
                throw OpencodeError(`This opencode speaks ACP version ${response.protocolVersion}, but version ${PROTOCOL_VERSION} is needed.`, 'request');
            }
        } finally {
            clearTimeout(timer!);
        }
    }

    /** Turns protocol errors into ones the UI can explain, and fails if the process stops first. */
    protected async run<T>(request: Promise<T>): Promise<T> {
        try {
            return await Promise.race([request, this.stopped]);
        } catch (error) {
            if (failureOf(error)) {
                throw error;
            }
            if (this.isStopped || this.connection.signal.aborted) {
                // The pipe closes slightly before the exit is reported. The exit has the useful message.
                await Promise.race([this.stopped, new Promise(resolve => setTimeout(resolve, 1000))]);
            }
            const message = error instanceof Error ? error.message : String(error);
            throw OpencodeError(message, error instanceof RequestError && error.code === AUTH_REQUIRED ? 'auth-required' : 'request');
        }
    }

    async openSession({ cwd, additionalDirectories, resume }: OpenSessionRequest): Promise<OpencodeSession> {
        const known = resume && this.sessions.get(resume);
        if (known) {
            return this.describe(known);
        }
        const params = { cwd, additionalDirectories, mcpServers: [] };
        const { agent } = this.connection;
        let session: OpencodeSession;
        if (resume) {
            const response = await this.run(agent.request(methods.agent.session.resume, { ...params, sessionId: resume }));
            session = { sessionId: resume, configOptions: response.configOptions ?? [], commands: [] };
        } else {
            const response = await this.run<NewSessionResponse>(agent.request(methods.agent.session.new, params));
            session = { sessionId: response.sessionId, configOptions: response.configOptions ?? [], commands: [] };
            this.unused.add(session.sessionId);
        }
        this.sessions.set(session.sessionId, session);
        return this.describe(session);
    }

    protected describe(session: OpencodeSession): OpencodeSession {
        return { ...session, commands: this.commands.get(session.sessionId) ?? [] };
    }

    async prompt(sessionId: string, prompt: ContentBlock[]): Promise<PromptResponse> {
        // opencode allows one turn per session. A cancelled one may still be winding down.
        while (this.turns.has(sessionId)) {
            await this.turns.get(sessionId)!.catch(() => { });
        }
        this.unused.delete(sessionId);
        const turn = this.run(this.connection.agent.request(methods.agent.session.prompt, { sessionId, prompt }));
        this.turns.set(sessionId, turn);
        try {
            return await turn;
        } finally {
            this.turns.delete(sessionId);
        }
    }

    async cancel(sessionId: string): Promise<void> {
        this.questions.get(sessionId)?.forEach(cancel => cancel());
        if (!this.isStopped) {
            await this.connection.agent.notify(methods.agent.session.cancel, { sessionId });
        }
    }

    async setConfigOption(sessionId: string, configId: string, value: string): Promise<SessionConfigOption[]> {
        const { configOptions } = await this.run(this.connection.agent.request(methods.agent.session.setConfigOption, { sessionId, configId, value }));
        const session = this.sessions.get(sessionId);
        if (session) {
            session.configOptions = configOptions;
        }
        return configOptions;
    }

    /** Removes the sessions nobody used, then lets opencode exit by itself before forcing it. */
    async dispose(): Promise<void> {
        if (this.isStopped) {
            return;
        }
        const timeout = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms).unref());
        for (const sessionId of this.turns.keys()) {
            await this.cancel(sessionId).catch(() => { });
        }
        const cleanup = [...this.unused].map(sessionId => this.run(this.connection.agent.request(methods.agent.session.delete, { sessionId })));
        await Promise.race([Promise.allSettled(cleanup), timeout(1500)]);
        this.child.stdin!.end();
        await Promise.race([this.stopped.catch(() => { }), timeout(2000)]);
        this.kill();
    }

    kill(): void {
        if (!this.isStopped) {
            this.child.kill();
        }
    }
}
