import { ChatWelcomeMessageProvider } from '@theia/ai-chat-ui/lib/browser/chat-tree-view/chat-view-tree-widget';
import { AI_CHAT_SHOW_CHATS_COMMAND } from '@theia/ai-chat-ui/lib/browser/chat-view-commands';
import { CommandService } from '@theia/core';
import { inject, injectable } from '@theia/core/shared/inversify';
import * as React from '@theia/core/shared/react';

/** What an empty chat shows. */
@injectable()
export class OpencodeWelcome implements ChatWelcomeMessageProvider {

    @inject(CommandService) protected readonly commands: CommandService;

    // Theia asks whether one of its own language models is set up. opencode brings its models along.
    readonly hasReadyModels = true;
    readonly modelRequirementBypassed = true;

    renderWelcomeMessage(): React.ReactNode {
        return <div key='opencode' className='opencode-welcome'>
            <h2>What should opencode do?</h2>
            <p>Mention a file with <code>@src/file.ts</code>, or type <code>/</code> to see the commands.
                To add the code you have selected, press <kbd>Ctrl+Alt+K</kbd> in the editor.</p>
            <button className='theia-button secondary' onClick={() => this.commands.executeCommand(AI_CHAT_SHOW_CHATS_COMMAND.id)}>Earlier Chats</button>
        </div>;
    }
}
