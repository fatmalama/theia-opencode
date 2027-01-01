import { ChatResponseContent, ToolCallChatResponseContent } from '@theia/ai-chat';
import { ChatResponsePartRenderer } from '@theia/ai-chat-ui/lib/browser/chat-response-part-renderer';
import { generateUuid, InMemoryResources, URI } from '@theia/core';
import { codicon, DiffUris, open, OpenerService } from '@theia/core/lib/browser';
import { inject, injectable } from '@theia/core/shared/inversify';
import * as React from '@theia/core/shared/react';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { structuredPatch } from 'diff';
import { FileDiff, ToolCallView } from '../common/tool-call-view.js';
import { OPENCODE_TOOL_DATA } from './opencode-turn.js';

const KIND_ICONS: Record<ToolCallView['kind'], string> = {
    read: 'file', edit: 'edit', delete: 'trash', move: 'arrow-right', search: 'search', execute: 'terminal',
    think: 'checklist', fetch: 'globe', switch_mode: 'arrow-swap', other: 'tools'
};
const STATUS_ICONS: Record<ToolCallView['status'], [string, string]> = {
    pending: ['circle-outline', 'Waiting'],
    in_progress: ['loading', 'Running'],
    completed: ['check', 'Done'],
    failed: ['error', 'Failed'],
    cancelled: ['circle-slash', 'Cancelled']
};

@injectable()
export class OpencodeToolRenderer implements ChatResponsePartRenderer<ToolCallChatResponseContent> {

    @inject(OpenerService) protected readonly openerService: OpenerService;
    @inject(InMemoryResources) protected readonly resources: InMemoryResources;
    @inject(WorkspaceService) protected readonly workspaceService: WorkspaceService;

    canHandle(response: ChatResponseContent): number {
        // Above Theia's own renderer, which has 10.
        return ToolCallChatResponseContent.is(response) && response.data?.agent === OPENCODE_TOOL_DATA.agent ? 20 : -1;
    }

    render(response: ToolCallChatResponseContent): React.ReactNode {
        let view: ToolCallView;
        try {
            view = JSON.parse(response.arguments ?? '');
        } catch {
            return <div>{response.name}</div>;
        }
        const isPlan = view.kind === 'think';
        const [icon, label] = STATUS_ICONS[view.status];
        const body = <>
            {view.diffs.map((diff, index) => <DiffView key={index} diff={diff} name={this.relativePath(diff.path)} open={() => this.openDiff(diff)} />)}
            {view.diffs.length === 0 && view.input && view.input !== '{}' && !isPlan && <pre className='opencode-output'>{view.input}</pre>}
            {view.output && <pre className='opencode-output'>{view.output}</pre>}
        </>;
        const hasBody = view.diffs.length > 0 || !!view.output || !!view.input;
        return <details key={view.diffs.length > 0 ? 'diff' : 'plain'} className='opencode-tool' open={isPlan || view.diffs.length > 0}>
            <summary>
                <span className={codicon(KIND_ICONS[view.kind] ?? 'tools')} />
                <span className='opencode-title'>{view.title}</span>
                {view.locations.slice(0, 3).map(({ path, line }, index) =>
                    <a key={index} title={path} onClick={event => { event.preventDefault(); this.openFile(path, line); }}>{new URI(path).path.base}</a>)}
                {!isPlan && <span title={label} aria-label={label} className={`${codicon(icon)} opencode-status-${view.status}${icon === 'loading' ? ' theia-animation-spin' : ''}`} />}
            </summary>
            {hasBody && body}
        </details>;
    }

    protected relativePath(path: string): string {
        const uri = URI.fromFilePath(path);
        return this.workspaceService.getWorkspaceRootUri(uri)?.relative(uri)?.toString() ?? path;
    }

    protected openFile(path: string, line?: number): void {
        const uri = path.startsWith('/') ? URI.fromFilePath(path) : this.workspaceService.tryGetRoots()[0]?.resource.resolve(path);
        if (uri) {
            open(this.openerService, uri, line ? { selection: { start: { line: line - 1, character: 0 } } } : undefined);
        }
    }

    protected async openDiff({ path, oldText, newText }: FileDiff): Promise<void> {
        // The file name at the end gives the editors their syntax highlighting.
        const base = new URI(`mem-opencode:/${generateUuid()}`);
        const { base: name } = URI.fromFilePath(path).path;
        const before = this.resources.add(base.resolve('before').resolve(name), oldText);
        const after = this.resources.add(base.resolve('after').resolve(name), newText);
        const widget = await open(this.openerService, DiffUris.encode(before.uri, after.uri, `${name} (opencode)`)) as { disposed?: { connect(callback: () => void): void } } | undefined;
        const release = () => { before.dispose(); after.dispose(); };
        widget?.disposed ? widget.disposed.connect(release) : release();
    }
}

const DiffView: React.FC<{ diff: FileDiff, name: string, open: () => void }> = ({ diff, name, open: openDiff }) => {
    const hunks = React.useMemo(() => structuredPatch('', '', diff.oldText, diff.newText, '', '', { context: 2, timeout: 500 })?.hunks, [diff.oldText, diff.newText]);
    const lines = hunks?.flatMap(hunk => [`@@ line ${hunk.newStart} @@`, ...hunk.lines]);
    const count = (sign: string) => lines?.filter(line => line.startsWith(sign)).length ?? 0;
    const className = (line: string) => line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : line.startsWith('@@') ? 'hunk' : undefined;
    return <div className='opencode-diff'>
        <div className='opencode-diff-header'>
            <span className='opencode-title' title={diff.path}>{name}</span>
            {lines && <span><span className='added'>+{count('+')}</span> <span className='removed'>-{count('-')}</span></span>}
            <button className='theia-button secondary' onClick={openDiff}>Open Diff</button>
        </div>
        {lines
            ? <pre className='opencode-output'>{lines.slice(0, 400).map((line, index) => <div key={index} className={className(line)}>{line}</div>)}
                {lines.length > 400 && <div className='hunk'>… {lines.length - 400} more lines. Open the diff to see them.</div>}</pre>
            : <div>This change is too large to preview here. Open the diff to see it.</div>}
    </div>;
};
