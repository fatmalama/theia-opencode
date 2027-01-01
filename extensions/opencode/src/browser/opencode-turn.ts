import type {
    CreateElicitationRequest, CreateElicitationResponse, ElicitationPropertySchema, PermissionOption, RequestPermissionRequest, RequestPermissionResponse,
    SessionUpdate, ToolCall, ToolCallUpdate
} from '@agentclientprotocol/sdk';
import {
    ChatResponseContent, MarkdownChatResponseContentImpl, MutableChatRequestModel, QuestionResponseContentImpl, ThinkingChatResponseContentImpl, ToolCallChatResponseContentImpl
} from '@theia/ai-chat';
import { QuickInputService } from '@theia/core/lib/browser';
import { isSettled, ToolCallView, updateToolCall } from '../common/tool-call-view.js';
import { TurnHandler } from './opencode-client.js';

/** Marks our tool calls. Unlike a subclass, this is still there after the chat was saved and restored. */
export const OPENCODE_TOOL_DATA = { agent: 'opencode' };
const PLAN_ID = 'opencode-plan';
const KIND_QUESTIONS: Partial<Record<ToolCallView['kind'], string>> = {
    read: 'read this', edit: 'edit this file', delete: 'delete this', move: 'move this', search: 'search for this', execute: 'run this command', fetch: 'fetch this'
};

type Choice = { text: string; value: string; description?: string };
type Answer = string | number | boolean | string[];

const isChild = (meta: Record<string, unknown> | null | undefined): boolean => meta?.['opencode/child-session'] !== undefined;

/** Writes one opencode turn into the response of a chat request. */
export class OpencodeTurn implements TurnHandler {

    protected readonly tools = new Map<string, ToolCallView>();
    protected readonly open = new Set<() => void>();
    title?: string;

    constructor(protected readonly request: MutableChatRequestModel, protected readonly quickInput: QuickInputService) { }

    protected add(content: ChatResponseContent): void {
        this.request.response.response.addContent(content);
    }

    update(update: SessionUpdate): void {
        switch (update.sessionUpdate) {
            case 'agent_message_chunk':
                // A subagent reports back to opencode, which then answers the user itself.
                if (update.content.type === 'text' && !isChild(update._meta)) {
                    this.add(new MarkdownChatResponseContentImpl(update.content.text));
                }
                break;
            case 'agent_thought_chunk':
                if (update.content.type === 'text' && !isChild(update._meta)) {
                    this.add(new ThinkingChatResponseContentImpl(update.content.text, ''));
                }
                break;
            case 'tool_call':
            case 'tool_call_update':
                this.updateTool(update);
                break;
            case 'plan': {
                const marks = { completed: '[x]', in_progress: '[~]', pending: '[ ]' };
                const done = update.entries.filter(entry => entry.status === 'completed').length;
                this.show(PLAN_ID, {
                    title: `Plan (${done} of ${update.entries.length} done)`,
                    kind: 'think',
                    status: 'completed',
                    output: update.entries.map(entry => `${marks[entry.status]} ${entry.content}`).join('\n'),
                    diffs: [],
                    locations: []
                });
                break;
            }
            case 'usage_update': {
                const thousands = (tokens: number) => tokens < 1000 ? `${tokens}` : `${(tokens / 1000).toFixed(tokens < 100_000 ? 1 : 0)}K`;
                const cost = update.cost?.amount ? ` · ${update.cost.amount.toFixed(2)} ${update.cost.currency}` : '';
                this.request.session.setSuggestions([`Context: ${thousands(update.used)} of ${thousands(update.size)}${cost}`]);
                break;
            }
            case 'session_info_update':
                this.title = update.title ?? this.title;
                break;
        }
    }

    protected updateTool(update: ToolCall | ToolCallUpdate): void {
        this.show(update.toolCallId, updateToolCall(this.tools.get(update.toolCallId), update));
    }

    protected show(id: string, view: ToolCallView): void {
        this.tools.set(id, view);
        // Theia merges calls with the same id, and then takes over the new arguments.
        this.add(new ToolCallChatResponseContentImpl(id, view.title, JSON.stringify(view), isSettled(view), undefined, OPENCODE_TOOL_DATA));
    }

    async requestPermission({ toolCall, options }: RequestPermissionRequest): Promise<RequestPermissionResponse> {
        this.updateTool(toolCall);
        const { title, kind } = this.tools.get(toolCall.toolCallId)!;
        const describe = (option: PermissionOption) => option.kind === 'allow_always' ? 'opencode will not ask again for similar actions' : undefined;
        const answer = await this.ask(`Allow opencode to ${KIND_QUESTIONS[kind] ?? 'do this'}?\n\n${title}`,
            options.map(option => ({ text: option.name, value: option.optionId, description: describe(option) })));
        // Dismissing the question is a "no".
        const optionId = answer ?? options.find(option => option.kind === 'reject_once')?.optionId;
        return { outcome: optionId && !this.isCancelled ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } };
    }

    async requestInput(request: CreateElicitationRequest): Promise<CreateElicitationResponse> {
        if (request.mode !== 'form' || !('requestedSchema' in request)) {
            return { action: 'decline' };
        }
        const { properties = {}, required } = request.requestedSchema as { properties?: Record<string, ElicitationPropertySchema>, required?: string[] | null };
        const content: Record<string, Answer> = {};
        const names = Object.keys(properties);
        for (const name of names) {
            const schema = properties[name] as ElicitationPropertySchema & { title?: string | null, description?: string | null };
            const label = [names.length === 1 ? request.message : undefined, schema.title, schema.description].filter((text, i, all) => text && all.indexOf(text) === i);
            const answer = await this.askProperty(label.join('\n\n') || request.message, schema);
            if (this.isCancelled) {
                return { action: 'cancel' };
            }
            if (answer !== undefined) {
                content[name] = answer;
            } else if (required?.includes(name)) {
                return { action: 'decline' };
            }
        }
        return Object.keys(content).length > 0 ? { action: 'accept', content } : { action: 'decline' };
    }

    protected async askProperty(question: string, schema: ElicitationPropertySchema): Promise<Answer | undefined> {
        const choices = (source: unknown): Choice[] => {
            const { enum: values, oneOf, anyOf } = (source ?? {}) as { enum?: string[], oneOf?: EnumChoice[], anyOf?: EnumChoice[] };
            return (oneOf ?? anyOf)?.map(({ const: value, title, description }) => ({ text: title, value, description: description ?? undefined }))
                ?? values?.map(value => ({ text: value, value })) ?? [];
        };
        if (schema.type === 'array') {
            return this.askMany(question, choices((schema as { items?: unknown }).items));
        }
        if (schema.type === 'boolean') {
            const answer = await this.ask(question, [{ text: 'Yes', value: 'yes' }, { text: 'No', value: 'no' }]);
            return answer && answer === 'yes';
        }
        const options = choices(schema);
        if (options.length > 0) {
            return this.ask(question, options);
        }
        if (await this.ask(question, [{ text: 'Answer…', value: 'answer' }]) === undefined) {
            return undefined;
        }
        const text = await this.quickInput.input({ prompt: question, ignoreFocusLost: true });
        if (!text || schema.type === 'string') {
            return text || undefined;
        }
        return Number.isFinite(Number(text)) ? Number(text) : undefined;
    }

    protected ask(question: string, choices: Choice[]): Promise<string | undefined> {
        return this.withQuestion<string>(answer => new QuestionResponseContentImpl(question, choices, this.request,
            option => answer(option.value), { onSkip: () => answer(undefined) }));
    }

    protected askMany(question: string, choices: Choice[]): Promise<string[] | undefined> {
        return this.withQuestion<string[]>(answer => new QuestionResponseContentImpl(question, choices, this.request,
            options => answer(options.length > 0 ? options.map(option => option.value ?? option.text) : undefined), { multiSelect: true }));
    }

    /** Shows a question until it is answered, dismissed or the turn is cancelled. */
    protected withQuestion<T>(create: (answer: (value: T | undefined) => void) => QuestionResponseContentImpl): Promise<T | undefined> {
        if (this.isCancelled) {
            return Promise.resolve(undefined);
        }
        return new Promise(resolve => {
            const finish = (value: T | undefined) => {
                if (this.open.delete(dismiss)) {
                    this.request.response.stopWaitingForInput();
                    resolve(value);
                }
            };
            const question = create(finish);
            const dismiss = () => {
                finish(undefined);
                question.selectedOptions = [];
            };
            this.open.add(dismiss);
            this.add(question);
            this.request.response.waitForInput();
        });
    }

    protected get isCancelled(): boolean {
        return this.request.response.cancellationToken.isCancellationRequested;
    }

    /** Leaves nothing behind that looks as if it were still going on. */
    end(): void {
        [...this.open].forEach(dismiss => dismiss());
        for (const [id, view] of this.tools) {
            if (!isSettled(view)) {
                this.show(id, { ...view, status: 'cancelled' });
            }
        }
    }
}

interface EnumChoice {
    const: string;
    title: string;
    description?: string | null;
}
