import { ChatService } from '@theia/ai-chat';
import { AIChatContribution } from '@theia/ai-chat-ui/lib/browser/ai-chat-ui-contribution';
import { PromptService } from '@theia/ai-core/lib/common/prompt-service';
import { Command, CommandContribution, CommandRegistry, ILogger, MenuContribution, MenuModelRegistry, MessageService, PreferenceService } from '@theia/core';
import {
    FrontendApplication, FrontendApplicationContribution, KeybindingContribution, KeybindingRegistry, QuickInputService, StatusBar, StatusBarAlignment
} from '@theia/core/lib/browser';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { EditorManager } from '@theia/editor/lib/browser';
import { EditorContextMenu } from '@theia/editor/lib/browser/editor-menu';
import { TerminalService } from '@theia/terminal/lib/browser/base/terminal-service';
import { WorkspaceService, WorkspaceTrustService } from '@theia/workspace/lib/browser';
import { formatFileReference } from '../common/file-references.js';
import { OPENCODE_AGENT_ID, OPENCODE_EXECUTABLE_PREF } from '../common/opencode-protocol.js';
import { OPENCODE_LOGIN, OpencodeChatAgent } from './opencode-chat-agent.js';
import { choicesOf, OpencodeSessions } from './opencode-sessions.js';

const SELECT_MODEL: Command = { id: 'opencode.selectModel', category: 'opencode', label: 'Select Model' };
const SELECT_EFFORT: Command = { id: 'opencode.selectEffort', category: 'opencode', label: 'Select Effort' };
const ADD_TO_CHAT: Command = { id: 'opencode.addToChat', category: 'opencode', label: 'Add File or Selection to Chat' };
const CHAT_WIDTH = 440;
const STATUS_ID = 'opencode-model';
const COMMAND_PREFIX = 'opencode-command-';

@injectable()
export class OpencodeContribution implements FrontendApplicationContribution, CommandContribution, KeybindingContribution, MenuContribution {

    @inject(OpencodeSessions) protected readonly sessions: OpencodeSessions;
    @inject(OpencodeChatAgent) protected readonly agent: OpencodeChatAgent;
    @inject(ChatService) protected readonly chatService: ChatService;
    @inject(AIChatContribution) protected readonly chatView: AIChatContribution;
    @inject(PromptService) protected readonly promptService: PromptService;
    @inject(StatusBar) protected readonly statusBar: StatusBar;
    @inject(QuickInputService) protected readonly quickInput: QuickInputService;
    @inject(EditorManager) protected readonly editorManager: EditorManager;
    @inject(WorkspaceService) protected readonly workspaceService: WorkspaceService;
    @inject(WorkspaceTrustService) protected readonly trustService: WorkspaceTrustService;
    @inject(TerminalService) protected readonly terminalService: TerminalService;
    @inject(PreferenceService) protected readonly preferences: PreferenceService;
    @inject(MessageService) protected readonly messages: MessageService;
    @inject(ILogger) @named('opencode') protected readonly logger: ILogger;

    protected registeredCommands = '';

    onStart(): void {
        this.sessions.onDidChange(() => {
            this.registerSlashCommands();
            this.updateStatusBar();
        });
        this.chatService.onSessionEvent(() => this.updateStatusBar());
        this.agent.onDidNameChat(({ chatId, title }) => this.nameChat(chatId, title));
        // Not awaited: the window should not wait for opencode.
        this.workspaceService.ready.then(() => this.warmUp());
        this.trustService.onDidChangeWorkspaceTrust(() => this.warmUp());
        this.updateStatusBar();
    }

    /** Shows the chat when a folder is opened for the first time. Later, Theia restores the user's own layout. */
    async initializeLayout(app: FrontendApplication): Promise<void> {
        await this.chatView.openView({ reveal: true });
        app.shell.resize(CHAT_WIDTH, 'right');
    }

    protected async warmUp(): Promise<void> {
        try {
            await this.sessions.warmUp();
        } catch (error) {
            // The first message reports the problem in the chat, where it can be acted on.
            this.logger.warn('Could not start opencode ahead of time.', error);
        }
    }

    /** Lets the chat input complete opencode's commands. */
    protected registerSlashCommands(): void {
        const { commands } = this.sessions;
        const key = JSON.stringify(commands);
        if (key === this.registeredCommands) {
            return;
        }
        for (const { name } of JSON.parse(this.registeredCommands || '[]')) {
            this.promptService.removePromptFragment(COMMAND_PREFIX + name);
        }
        this.registeredCommands = key;
        for (const { name, description } of commands) {
            this.promptService.addBuiltInPromptFragment({
                id: COMMAND_PREFIX + name,
                template: `/${name}`,
                isCommand: true,
                commandName: name,
                commandDescription: description,
                commandAgents: [OPENCODE_AGENT_ID]
            });
        }
    }

    protected updateStatusBar(): void {
        const option = this.sessions.option(this.chatService.getActiveSession()?.model, 'model');
        const model = choicesOf(option).find(({ value }) => value === option?.currentValue);
        this.statusBar.setElement(STATUS_ID, {
            text: `$(terminal) ${model?.name ?? 'opencode'}`,
            tooltip: 'opencode: select the model of this chat',
            alignment: StatusBarAlignment.RIGHT,
            priority: 90,
            command: SELECT_MODEL.id
        });
    }

    /** Takes over opencode's title, unless the user has already chosen one. */
    protected nameChat(chatId: string, title: string): void {
        const chat = this.chatService.getSession(chatId);
        const first = chat?.model.getRequests()[0]?.request;
        if (chat && first && (!chat.title || chat.title === (first.displayText ?? first.text))) {
            this.chatService.renameSession(chatId, title);
        }
    }

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(SELECT_MODEL, { execute: () => this.select('model', 'Select a model for this chat and new ones') });
        registry.registerCommand(SELECT_EFFORT, { execute: () => this.select('effort', 'Select how hard the model thinks') });
        registry.registerCommand(ADD_TO_CHAT, {
            execute: () => this.addToChat(),
            isEnabled: () => this.editorManager.currentEditor?.editor.uri.scheme === 'file'
        });
        registry.registerCommand(OPENCODE_LOGIN, { execute: () => this.login() });
    }

    registerKeybindings(keybindings: KeybindingRegistry): void {
        keybindings.registerKeybinding({ command: ADD_TO_CHAT.id, keybinding: 'ctrlcmd+alt+k', when: 'editorTextFocus' });
    }

    registerMenus(menus: MenuModelRegistry): void {
        menus.registerMenuAction(EditorContextMenu.NAVIGATION, { commandId: ADD_TO_CHAT.id, label: 'Add to opencode Chat' });
    }

    protected async select(id: string, placeholder: string): Promise<void> {
        const chat = this.chatService.getActiveSession()?.model;
        try {
            await this.sessions.warmUp();
            const option = this.sessions.option(chat, id);
            const choices = choicesOf(option);
            if (choices.length === 0) {
                this.messages.info(id === 'effort' ? 'This model has no effort levels.' : 'No models yet. Open a trusted folder first, so that opencode can start.');
                return;
            }
            const items = choices.map(({ value, name, description }) => ({ label: name, description: value === option?.currentValue ? `${value} (current)` : value, detail: description, value }));
            const picked = await this.quickInput.showQuickPick(items, { placeholder, activeItem: items.find(({ value }) => value === option?.currentValue) });
            if (picked) {
                await this.sessions.select(chat, id, picked.value);
            }
        } catch (error) {
            this.messages.error(`opencode: ${(error as Error).message}`);
        }
    }

    protected async addToChat(): Promise<void> {
        const editor = this.editorManager.currentEditor?.editor;
        if (!editor) {
            return;
        }
        const { start, end } = editor.selection;
        const hasSelection = start.line !== end.line || start.character !== end.character;
        // A selection that ends at the start of a line does not include that line.
        const lastLine = end.character === 0 && end.line > start.line ? end.line : end.line + 1;
        const root = this.workspaceService.tryGetRoots()[0]?.resource;
        const reference = formatFileReference({
            path: root?.relative(editor.uri)?.toString() ?? editor.uri.path.fsPath(),
            ...hasSelection ? { startLine: start.line + 1, endLine: lastLine } : {}
        });
        const { inputWidget } = await this.chatView.openView({ activate: true });
        // The input creates its editor after it is first shown.
        for (let i = 0; i < 40 && !inputWidget.editor; i++) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        const control = inputWidget.editor?.getControl();
        if (control) {
            const text = control.getValue();
            control.setValue(`${text}${text && !/\s$/.test(text) ? ' ' : ''}${reference} `);
            control.setPosition(control.getModel()!.getFullModelRange().getEndPosition());
            control.focus();
        }
    }

    protected async login(): Promise<void> {
        const terminal = await this.terminalService.newTerminal({
            title: 'opencode login',
            shellPath: this.preferences.get<string>(OPENCODE_EXECUTABLE_PREF)?.trim() || 'opencode',
            shellArgs: ['auth', 'login']
        });
        await terminal.start();
        this.terminalService.open(terminal, { mode: 'activate' });
    }
}
