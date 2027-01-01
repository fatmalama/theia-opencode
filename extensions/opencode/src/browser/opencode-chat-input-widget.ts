import { AIChatInputWidget } from '@theia/ai-chat-ui/lib/browser/chat-input-widget';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { OpencodeChatAgent } from './opencode-chat-agent.js';
import { OpencodeSessions } from './opencode-sessions.js';

/** Theia reads an agent's modes once. Ours are only known after opencode has started. */
@injectable()
export class OpencodeChatInputWidget extends AIChatInputWidget {

    @inject(OpencodeSessions) protected readonly opencodeSessions: OpencodeSessions;
    @inject(OpencodeChatAgent) protected readonly opencodeAgent: OpencodeChatAgent;

    @postConstruct()
    protected override init(): void {
        super.init();
        this.toDispose.push(this.opencodeSessions.onDidChange(() => this.refreshModes()));
    }

    protected refreshModes(): void {
        const ids = (modes: { id: string }[] | undefined) => modes?.map(({ id }) => id).join('\n');
        if (this.receivingAgent?.agentId === this.opencodeAgent.id && ids(this.receivingAgent.modes) !== ids(this.opencodeAgent.modes)) {
            this.forceCapabilitiesRefresh = true;
            this.scheduleUpdateReceivingAgent();
        }
    }
}
