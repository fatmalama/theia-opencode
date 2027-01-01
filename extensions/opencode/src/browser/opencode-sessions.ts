import type { AvailableCommand, SessionConfigOption } from '@agentclientprotocol/sdk';
import { ChatModel, MutableChatModel } from '@theia/ai-chat';
import { Emitter, ILogger, PreferenceService } from '@theia/core';
import { StorageService } from '@theia/core/lib/browser';
import { inject, injectable, named, postConstruct } from '@theia/core/shared/inversify';
import { WorkspaceService, WorkspaceTrustService } from '@theia/workspace/lib/browser';
import { EMPTY_CHAT_STATE, OpencodeChatState, recordTurn, sessionToContinue } from '../common/chat-state.js';
import { failureOf, OPENCODE_EXECUTABLE_PREF, OpencodeService, OpencodeSession } from '../common/opencode-protocol.js';
import { OpencodeClientImpl } from './opencode-client.js';

const CHAT_STATE_KEY = 'opencode';
const DEFAULTS_KEY = 'opencode.defaults';
/** The effort levels on offer depend on the model, so the model goes first. */
const REMEMBERED_OPTIONS = ['model', 'effort'];

export interface SelectChoice {
    value: string;
    name: string;
    description?: string;
}

export function choicesOf(option: SessionConfigOption | undefined): SelectChoice[] {
    return option?.type !== 'select' ? [] : option.options
        .flatMap(entry => 'options' in entry ? entry.options : [entry])
        .map(({ value, name, description }) => ({ value, name, description: description ?? undefined }));
}

/** Keeps track of which opencode session belongs to which chat, and of the options each one uses. */
@injectable()
export class OpencodeSessions {

    @inject(OpencodeService) protected readonly service: OpencodeService;
    @inject(OpencodeClientImpl) protected readonly client: OpencodeClientImpl;
    @inject(WorkspaceService) protected readonly workspaceService: WorkspaceService;
    @inject(WorkspaceTrustService) protected readonly trustService: WorkspaceTrustService;
    @inject(PreferenceService) protected readonly preferences: PreferenceService;
    @inject(StorageService) protected readonly storage: StorageService;
    @inject(ILogger) @named('opencode') protected readonly logger: ILogger;

    protected readonly onDidChangeEmitter = new Emitter<void>();
    /** Fires when commands or options may have changed. */
    readonly onDidChange = this.onDidChangeEmitter.event;

    protected readonly live = new Map<string, OpencodeSession>();
    /** An unused session. It tells us the options before the first message, and then serves that message. */
    protected spare?: Promise<OpencodeSession>;
    /** The last session we heard from, for chats that have none yet. */
    protected latest?: OpencodeSession;

    @postConstruct()
    protected init(): void {
        this.client.onUpdate(({ sessionId, update }) => {
            const session = this.live.get(sessionId);
            if (session && update.sessionUpdate === 'available_commands_update') {
                session.commands = update.availableCommands;
                this.onDidChangeEmitter.fire();
            } else if (session && update.sessionUpdate === 'config_option_update') {
                session.configOptions = update.configOptions;
                this.onDidChangeEmitter.fire();
            }
        });
        this.client.onDidStop(() => this.reset());
        this.workspaceService.onWorkspaceChanged(() => this.reset());
        this.preferences.onPreferenceChanged(({ preferenceName }) => {
            if (preferenceName === OPENCODE_EXECUTABLE_PREF) {
                this.reset();
            }
        });
    }

    get commands(): AvailableCommand[] {
        return this.latest?.commands ?? [];
    }

    /** opencode runs code from the project's own configuration, so the folder has to be trusted. */
    async isTrusted(): Promise<boolean> {
        return this.trustService.getWorkspaceTrust();
    }

    async requestTrust(): Promise<boolean> {
        return await this.isTrusted() || await this.trustService.requestWorkspaceTrust() === true;
    }

    stateOf(chat: ChatModel): OpencodeChatState {
        return { ...EMPTY_CHAT_STATE, ...chat.settings?.[CHAT_STATE_KEY] as Partial<OpencodeChatState> | undefined };
    }

    protected setState(chat: ChatModel, state: OpencodeChatState): void {
        // The chats of this window are always mutable. Only their public type is not.
        (chat as MutableChatModel).setSettings({ ...chat.settings, [CHAT_STATE_KEY]: state });
    }

    /** Starts opencode ahead of the first message. */
    async warmUp(): Promise<void> {
        if (this.workspaceService.tryGetRoots().length > 0 && await this.isTrusted()) {
            await this.getSpare();
        }
    }

    protected getSpare(): Promise<OpencodeSession> {
        if (!this.spare) {
            const spare = this.open().then(session => this.applyDefaults(session));
            this.spare = spare;
            spare.catch(() => {
                if (this.spare === spare) {
                    this.spare = undefined;
                }
            });
        }
        return this.spare;
    }

    /**
     * Provides the session for the next message of a chat.
     * `isNew` means that it knows nothing about the chat's earlier messages.
     */
    async acquire(chat: ChatModel, earlierRequestIds: string[]): Promise<{ session: OpencodeSession, isNew: boolean }> {
        const state = this.stateOf(chat);
        const earlier = sessionToContinue(state, earlierRequestIds);
        if (earlier) {
            try {
                const session = await this.open(earlier);
                return { session: await this.applyOptions(session, state.config), isNew: false };
            } catch (error) {
                if (failureOf(error) !== 'request') {
                    throw error;
                }
                this.logger.warn(`Could not resume opencode session ${earlier}. Continuing in a new one.`, error);
            }
        }
        const spare = this.getSpare();
        this.spare = undefined;
        const session = await this.applyDefaults(await spare);
        return { session: await this.applyOptions(session, state.config), isNew: true };
    }

    recordTurn(chat: ChatModel, requestId: string, sessionId: string): void {
        this.setState(chat, recordTurn(this.stateOf(chat), requestId, sessionId));
    }

    protected async open(resume?: string): Promise<OpencodeSession> {
        const [root, ...others] = this.workspaceService.tryGetRoots().map(({ resource }) => resource.path.fsPath());
        if (!root) {
            throw new Error('Open a folder first. opencode works on the files of a folder.');
        }
        const session = await this.service.openSession({
            cwd: root,
            additionalDirectories: others,
            resume,
            executable: this.preferences.get<string>(OPENCODE_EXECUTABLE_PREF)?.trim() || undefined
        });
        this.live.set(session.sessionId, session);
        this.latest = session;
        this.onDidChangeEmitter.fire();
        return session;
    }

    /** Forgets the open sessions, because their opencode is gone or no longer the right one. They can still be resumed. */
    reset(): void {
        this.live.clear();
        this.spare = undefined;
    }

    protected sessionOf(chat: ChatModel | undefined): OpencodeSession | undefined {
        const id = chat && sessionToContinue(this.stateOf(chat), chat.getRequests().map(request => request.id));
        return id ? this.live.get(id) : undefined;
    }

    option(chat: ChatModel | undefined, id: string): SessionConfigOption | undefined {
        return (this.sessionOf(chat) ?? this.latest)?.configOptions.find(option => option.id === id);
    }

    /** Selects an option for this chat and, except for the mode, for chats started later. */
    async select(chat: ChatModel | undefined, id: string, value: string): Promise<void> {
        await this.set(this.sessionOf(chat) ?? await this.getSpare(), id, value);
        if (REMEMBERED_OPTIONS.includes(id)) {
            await this.storage.setData(DEFAULTS_KEY, { ...await this.defaults(), [id]: value });
            if (chat) {
                const state = this.stateOf(chat);
                this.setState(chat, { ...state, config: { ...state.config, [id]: value } });
            }
        }
    }

    async set(session: OpencodeSession, id: string, value: string): Promise<void> {
        session.configOptions = await this.service.setConfigOption(session.sessionId, id, value);
        this.onDidChangeEmitter.fire();
    }

    protected async defaults(): Promise<Record<string, string>> {
        return await this.storage.getData<Record<string, string>>(DEFAULTS_KEY) ?? {};
    }

    protected async applyDefaults(session: OpencodeSession): Promise<OpencodeSession> {
        return this.applyOptions(session, await this.defaults());
    }

    /** Sets what differs. Skips values that are no longer on offer, such as a removed model. */
    protected async applyOptions(session: OpencodeSession, values: Record<string, string>): Promise<OpencodeSession> {
        for (const id of REMEMBERED_OPTIONS) {
            const option = session.configOptions.find(candidate => candidate.id === id);
            if (values[id] && option && option.currentValue !== values[id] && choicesOf(option).some(({ value }) => value === values[id])) {
                await this.set(session, id, values[id]);
            }
        }
        return session;
    }
}
