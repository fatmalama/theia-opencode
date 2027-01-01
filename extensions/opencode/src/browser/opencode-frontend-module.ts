import { ChatAgent } from '@theia/ai-chat';
import { ChatResponsePartRenderer } from '@theia/ai-chat-ui/lib/browser/chat-response-part-renderer';
import { ChatWelcomeMessageProvider } from '@theia/ai-chat-ui/lib/browser/chat-tree-view/chat-view-tree-widget';
import { AIChatInputWidget } from '@theia/ai-chat-ui/lib/browser/chat-input-widget';
import { DefaultChatAgentId } from '@theia/ai-chat/lib/common/chat-agent-service';
import { ChatSessionNamingService } from '@theia/ai-chat/lib/common/chat-session-naming-service';
import { Agent } from '@theia/ai-core';
import { CommandContribution, MenuContribution, PreferenceContribution } from '@theia/core';
import { FrontendApplicationContribution, KeybindingContribution, RemoteConnectionProvider, ServiceConnectionProvider } from '@theia/core/lib/browser';
import { ContainerModule } from '@theia/core/shared/inversify';
import '../../src/browser/style/opencode.css';
import { OpencodePreferenceSchema } from '../common/opencode-preferences.js';
import { OPENCODE_AGENT_ID, OPENCODE_SERVICE_PATH, OpencodeService } from '../common/opencode-protocol.js';
import { OpencodeChatAgent } from './opencode-chat-agent.js';
import { OpencodeChatInputWidget } from './opencode-chat-input-widget.js';
import { OpencodeClientImpl } from './opencode-client.js';
import { OpencodeContribution } from './opencode-contribution.js';
import { OpencodePromptBuilder } from './opencode-prompt.js';
import { OpencodeSessions } from './opencode-sessions.js';
import { OpencodeToolRenderer } from './opencode-tool-renderer.js';
import { OpencodeWelcome } from './opencode-welcome.js';

export default new ContainerModule((bind, _unbind, _isBound, rebind) => {
    bind(PreferenceContribution).toConstantValue({ schema: OpencodePreferenceSchema });

    bind(OpencodeClientImpl).toSelf().inSingletonScope();
    bind(OpencodeService).toDynamicValue(({ container }) =>
        container.get<ServiceConnectionProvider>(RemoteConnectionProvider).createProxy(OPENCODE_SERVICE_PATH, container.get(OpencodeClientImpl))
    ).inSingletonScope();
    bind(OpencodeSessions).toSelf().inSingletonScope();
    bind(OpencodePromptBuilder).toSelf().inSingletonScope();

    bind(OpencodeChatAgent).toSelf().inSingletonScope();
    bind(Agent).toService(OpencodeChatAgent);
    bind(ChatAgent).toService(OpencodeChatAgent);
    bind(DefaultChatAgentId).toConstantValue({ id: OPENCODE_AGENT_ID });

    rebind(AIChatInputWidget).to(OpencodeChatInputWidget);
    // Theia names chats with a language model of its own, and this app has none. opencode provides the titles.
    rebind(ChatSessionNamingService).toConstantValue({ generateChatSessionName: async () => undefined } as unknown as ChatSessionNamingService);

    bind(OpencodeToolRenderer).toSelf().inSingletonScope();
    bind(ChatResponsePartRenderer).toService(OpencodeToolRenderer);

    bind(ChatWelcomeMessageProvider).to(OpencodeWelcome).inSingletonScope();

    bind(OpencodeContribution).toSelf().inSingletonScope();
    for (const contribution of [FrontendApplicationContribution, CommandContribution, KeybindingContribution, MenuContribution]) {
        bind(contribution).toService(OpencodeContribution);
    }
});
