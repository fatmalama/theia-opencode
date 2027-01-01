import {
    ChatAgent, ChatAgentLocation, ChatMode, CommandChatResponseContentImpl, ErrorChatResponseContentImpl, MarkdownChatResponseContentImpl, MutableChatRequestModel
} from '@theia/ai-chat';
import { Command, DisposableCollection, Emitter } from '@theia/core';
import { CommonCommands, QuickInputService } from '@theia/core/lib/browser';
import { inject, injectable } from '@theia/core/shared/inversify';
import { failureOf, OPENCODE_AGENT_ID, OPENCODE_EXECUTABLE_PREF, OpencodeService } from '../common/opencode-protocol.js';
import { OpencodeClientImpl } from './opencode-client.js';
import { OpencodePromptBuilder } from './opencode-prompt.js';
import { choicesOf, OpencodeSessions } from './opencode-sessions.js';
import { OpencodeTurn } from './opencode-turn.js';

export const OPENCODE_LOGIN: Command = { id: 'opencode.login', category: 'opencode', label: 'Log In to a Provider' };

@injectable()
export class OpencodeChatAgent implements ChatAgent {

    readonly id = OPENCODE_AGENT_ID;
    readonly name = OPENCODE_AGENT_ID;
    readonly description = 'The opencode coding agent. Uses your opencode providers and configuration.';
    readonly iconClass = 'codicon codicon-terminal';
    readonly locations = ChatAgentLocation.ALL;
    readonly tags = ['Chat'];
    readonly variables = [];
    readonly prompts = [];
    readonly languageModelRequirements = [];
    readonly agentSpecificVariables = [];
    readonly functions = [];

    @inject(OpencodeService) protected readonly service: OpencodeService;
    @inject(OpencodeClientImpl) protected readonly client: OpencodeClientImpl;
    @inject(OpencodeSessions) protected readonly sessions: OpencodeSessions;
    @inject(OpencodePromptBuilder) protected readonly promptBuilder: OpencodePromptBuilder;
    @inject(QuickInputService) protected readonly quickInput: QuickInputService;

    protected readonly onDidNameChatEmitter = new Emitter<{ chatId: string, title: string }>();
    readonly onDidNameChat = this.onDidNameChatEmitter.event;

    get modes(): ChatMode[] {
        const option = this.sessions.option(undefined, 'mode');
        return choicesOf(option).map(({ value, name }, index) => ({ id: value, name, isDefault: index === 0 }));
    }

    async invoke(request: MutableChatRequestModel): Promise<void> {
        const { response, session: chat } = request;
        const turn = new OpencodeTurn(request, this.quickInput);
        const toDispose = new DisposableCollection();
        try {
            if (!await this.sessions.requestTrust()) {
                throw new Error('opencode can run code from a project\'s configuration, so it only works in folders you trust.');
            }
            const requests = chat.getRequests().map(({ id }) => id);
            const { session, isNew } = await this.sessions.acquire(chat, requests.slice(0, requests.indexOf(request.id)));
            const { sessionId } = session;
            const mode = session.configOptions.find(({ id }) => id === 'mode');
            const { modeId } = request.request;
            if (modeId && mode && mode.currentValue !== modeId && choicesOf(mode).some(({ value }) => value === modeId)) {
                await this.sessions.set(session, 'mode', modeId);
            }
            await this.promptBuilder.saveOpenFiles();
            const prompt = await this.promptBuilder.build(request, isNew);
            if (response.cancellationToken.isCancellationRequested) {
                return;
            }
            toDispose.push(this.client.handleTurn(sessionId, turn));
            toDispose.push(response.cancellationToken.onCancellationRequested(() => {
                this.service.cancel(sessionId);
                turn.end();
            }));
            this.sessions.recordTurn(chat, request.id, sessionId);
            const { stopReason } = await this.service.prompt(sessionId, prompt);
            turn.end();
            if (stopReason === 'max_tokens' || stopReason === 'max_turn_requests' || stopReason === 'refusal') {
                const reasons = { max_tokens: 'the model ran out of tokens', max_turn_requests: 'it reached the limit of steps per turn', refusal: 'the model refused to continue' };
                response.response.addContent(new MarkdownChatResponseContentImpl(`\n\n*opencode stopped early: ${reasons[stopReason]}.*`));
            }
            if (!response.cancellationToken.isCancellationRequested) {
                response.complete();
            }
            if (turn.title) {
                this.onDidNameChatEmitter.fire({ chatId: chat.id, title: turn.title });
            }
        } catch (error) {
            turn.end();
            if (!response.cancellationToken.isCancellationRequested) {
                this.showError(request, error);
            }
        } finally {
            toDispose.dispose();
        }
    }

    protected showError(request: MutableChatRequestModel, error: unknown): void {
        const failure = failureOf(error);
        const cause = error instanceof Error ? error : new Error(String((error as { message?: string })?.message ?? error));
        const { response } = request;
        response.response.addContent(new ErrorChatResponseContentImpl(cause));
        if (failure === 'missing-executable') {
            response.response.addContent(new MarkdownChatResponseContentImpl(
                `Install opencode, or set \`${OPENCODE_EXECUTABLE_PREF}\` to the full path of its executable. Then send your message again.`));
            response.response.addContent(new CommandChatResponseContentImpl({ ...CommonCommands.OPEN_PREFERENCES, label: 'Open Settings' }, undefined, [OPENCODE_EXECUTABLE_PREF]));
        } else if (failure === 'auth-required') {
            response.response.addContent(new MarkdownChatResponseContentImpl('Log in to the provider of this model, or choose another model. Then send your message again.'));
            response.response.addContent(new CommandChatResponseContentImpl(OPENCODE_LOGIN));
        }
        response.error(cause);
    }
}
