import type { ContentBlock, PromptResponse, SessionConfigOption } from '@agentclientprotocol/sdk';
import { Disposable } from '@theia/core/lib/common/disposable';
import { injectable } from '@theia/core/shared/inversify';
import { OpencodeClient, OpencodeError, OpencodeService, OpencodeSession, OpenSessionRequest } from '../common/opencode-protocol.js';
import { OpencodeProcess } from './opencode-process.js';

/** Serves one window. Starts opencode on first use, and again if it has stopped since. */
@injectable()
export class OpencodeServiceImpl implements OpencodeService, Disposable {

    protected client: OpencodeClient;
    protected process?: Promise<OpencodeProcess>;
    protected command?: string;
    protected disposed = false;

    setClient(client: OpencodeClient): void {
        this.client = client;
    }

    async openSession(request: OpenSessionRequest): Promise<OpencodeSession> {
        return (await this.ensureProcess(request.executable || 'opencode')).openSession(request);
    }

    async prompt(sessionId: string, prompt: ContentBlock[]): Promise<PromptResponse> {
        return (await this.running()).prompt(sessionId, prompt);
    }

    async cancel(sessionId: string): Promise<void> {
        await (await this.process?.catch(() => undefined))?.cancel(sessionId);
    }

    async setConfigOption(sessionId: string, configId: string, value: string): Promise<SessionConfigOption[]> {
        return (await this.running()).setConfigOption(sessionId, configId, value);
    }

    protected async running(): Promise<OpencodeProcess> {
        if (!this.process) {
            throw OpencodeError('opencode is not running.', 'stopped');
        }
        return this.process;
    }

    protected ensureProcess(command: string): Promise<OpencodeProcess> {
        if (this.disposed) {
            return Promise.reject(OpencodeError('The window was closed.', 'stopped'));
        }
        if (this.process && this.command === command) {
            return this.process;
        }
        if (this.process) {
            this.process.then(previous => previous.dispose(), () => { });
            this.client.notifyStopped();
        }
        const starting = OpencodeProcess.start({ command }, this.client);
        this.process = starting;
        this.command = command;
        const forget = () => {
            if (this.process === starting) {
                this.process = undefined;
                this.client.notifyStopped();
            }
        };
        starting.then(process => process.stopped.catch(forget), forget);
        return starting;
    }

    dispose(): void {
        this.disposed = true;
        this.process?.then(process => process.dispose(), () => { });
        this.process = undefined;
    }
}
