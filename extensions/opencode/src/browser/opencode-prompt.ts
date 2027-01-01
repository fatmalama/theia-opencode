import type { ContentBlock } from '@agentclientprotocol/sdk';
import { MutableChatRequestModel } from '@theia/ai-chat';
import { ImageContextVariable } from '@theia/ai-chat/lib/common/image-context-variable';
import { URI } from '@theia/core';
import { Saveable } from '@theia/core/lib/browser';
import { inject, injectable } from '@theia/core/shared/inversify';
import { EditorManager } from '@theia/editor/lib/browser';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { extractLines, parseFileReferences } from '../common/file-references.js';
import { OPENCODE_AGENT_ID } from '../common/opencode-protocol.js';

/** Turns a chat request, with everything attached to it, into an ACP prompt. */
@injectable()
export class OpencodePromptBuilder {

    @inject(FileService) protected readonly fileService: FileService;
    @inject(WorkspaceService) protected readonly workspaceService: WorkspaceService;
    @inject(EditorManager) protected readonly editorManager: EditorManager;

    /** opencode reads files from disk, so it would miss unsaved changes. */
    async saveOpenFiles(): Promise<void> {
        await Promise.all(this.editorManager.all
            .filter(widget => widget.editor.uri.scheme === 'file' && Saveable.isDirty(widget))
            .map(widget => Saveable.save(widget)));
    }

    async build(request: MutableChatRequestModel, includeHistory: boolean): Promise<ContentBlock[]> {
        const text = this.textOf(request);
        const blocks: ContentBlock[] = [{ type: 'text', text }];
        const attached = new Set<string>();
        const attach = async (path: string) => {
            const uri = await this.resolve(path);
            if (uri && !attached.has(uri.toString())) {
                attached.add(uri.toString());
                blocks.push({ type: 'resource_link', uri: uri.toString(), name: uri.path.base });
            }
        };
        for (const { path, startLine, endLine } of parseFileReferences(text)) {
            if (startLine === undefined) {
                await attach(path);
                continue;
            }
            const uri = await this.resolve(path);
            if (uri) {
                const { value } = await this.fileService.read(uri);
                blocks.push({
                    type: 'resource',
                    resource: { uri: `${uri}#L${startLine}-L${endLine}`, mimeType: 'text/plain', text: extractLines(value, startLine, endLine!) }
                });
            }
        }
        for (const variable of request.context.variables) {
            const image = ImageContextVariable.parseResolved(variable);
            if (image) {
                blocks.push({ type: 'image', data: image.data, mimeType: image.mimeType });
            } else if (variable.variable.name === 'file' && variable.arg) {
                await attach(variable.arg);
            } else if (variable.contextValue) {
                blocks.push({
                    type: 'resource',
                    resource: { uri: `theia://context/${encodeURIComponent(variable.variable.name)}`, mimeType: 'text/plain', text: variable.contextValue }
                });
            }
        }
        const history = includeHistory ? this.historyOf(request) : undefined;
        // At the end, because opencode only recognizes a /command at the start of the prompt.
        return history ? [...blocks, { type: 'text', text: history }] : blocks;
    }

    protected textOf(request: MutableChatRequestModel): string {
        return request.request.text.trim()
            .replace(new RegExp(`^@${OPENCODE_AGENT_ID}\\b\\s*`), '')
            // Theia's own spelling of a file mention.
            .replace(/(?<!\S)#file:(\S+)/g, '@$1');
    }

    /** The conversation so far, for a session that has not seen it. */
    protected historyOf(request: MutableChatRequestModel): string | undefined {
        const requests = request.session.getRequests();
        const earlier = requests.slice(0, requests.findIndex(({ id }) => id === request.id));
        if (earlier.length === 0) {
            return undefined;
        }
        const turns = earlier.map(({ request: { text }, response }) => {
            const reply = response.response.content.filter(({ kind }) => kind === 'markdownContent').map(content => content.asString?.() ?? '').join('\n\n');
            return `User:\n${text}\n\nAssistant:\n${reply}`;
        });
        return `<conversation_so_far>\n${turns.join('\n\n')}\n</conversation_so_far>`;
    }

    protected async resolve(path: string): Promise<URI | undefined> {
        const candidates = path.startsWith('/') ? [URI.fromFilePath(path)] : this.workspaceService.tryGetRoots().map(({ resource }) => resource.resolve(path));
        for (const uri of candidates) {
            if (await this.fileService.exists(uri) && !(await this.fileService.resolve(uri)).isDirectory) {
                return uri;
            }
        }
        return undefined;
    }
}
