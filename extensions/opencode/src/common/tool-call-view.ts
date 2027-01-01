import type { ToolCall, ToolCallStatus, ToolCallUpdate, ToolKind } from '@agentclientprotocol/sdk';

const OUTPUT_LIMIT = 20_000;

export interface FileDiff {
    path: string;
    oldText: string;
    newText: string;
}

/** What a tool call card shows. Plain data, because it is saved with the chat. */
export interface ToolCallView {
    title: string;
    kind: ToolKind;
    status: ToolCallStatus | 'cancelled';
    input?: string;
    output: string;
    diffs: FileDiff[];
    locations: { path: string; line?: number }[];
}

export function isSettled(view: ToolCallView): boolean {
    return view.status === 'completed' || view.status === 'failed' || view.status === 'cancelled';
}

function asText(value: unknown): string {
    if (value === undefined || value === null) {
        return '';
    }
    if (typeof value === 'object' && 'output' in value && typeof value.output === 'string') {
        return value.output;
    }
    return typeof value === 'string' ? value : JSON.stringify(value, undefined, 2);
}

function shorten(text: string): string {
    return text.length > OUTPUT_LIMIT ? `${text.slice(0, OUTPUT_LIMIT)}\n… (${text.length - OUTPUT_LIMIT} more characters)` : text;
}

/** Applies an update. Fields the update leaves out keep their value. */
export function updateToolCall(view: ToolCallView | undefined, update: ToolCall | ToolCallUpdate): ToolCallView {
    const next: ToolCallView = view ? { ...view } : { title: 'Tool call', kind: 'other', status: 'pending', output: '', diffs: [], locations: [] };
    next.title = update.title || next.title;
    next.kind = update.kind ?? next.kind;
    next.status = update.status ?? next.status;
    if (update.rawInput !== undefined && update.rawInput !== null) {
        next.input = shorten(asText(update.rawInput));
    }
    if (update.locations) {
        next.locations = update.locations.map(({ path, line }) => ({ path, line: line ?? undefined }));
    }
    if (update.content) {
        const diffs: FileDiff[] = [];
        const texts: string[] = [];
        for (const item of update.content) {
            if (item.type === 'diff') {
                diffs.push({ path: item.path, oldText: item.oldText ?? '', newText: item.newText });
            } else if (item.type === 'content' && item.content.type === 'text') {
                texts.push(item.content.text);
            }
        }
        // The preview sent with a permission request is not always repeated in the final update.
        next.diffs = diffs.length ? diffs : next.diffs;
        next.output = shorten(texts.join('\n'));
    }
    if (!next.output && update.rawOutput !== undefined) {
        next.output = shorten(asText(update.rawOutput));
    }
    return next;
}
