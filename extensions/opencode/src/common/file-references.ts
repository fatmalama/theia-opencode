/** A mention such as `@src/a.ts`, `@src/a.ts#10-20` or `@"my file.ts"#3`. Lines count from 1. */
export interface FileReference {
    path: string;
    startLine?: number;
    endLine?: number;
}

const REFERENCE = /(?<![^\s(])@(?:"([^"\n]+)"|([^\s#"@]+))(?:#(\d+)(?:-(\d+))?)?/g;

export function parseFileReferences(text: string): FileReference[] {
    return [...text.matchAll(REFERENCE)].map(([, quoted, plain, start, end]) => {
        // "see @a.ts." mentions a.ts, not "a.ts."
        const path = quoted ?? (start ? plain : plain.replace(/[.,;:!?)]+$/, ''));
        return start ? { path, startLine: Number(start), endLine: Number(end ?? start) } : { path };
    }).filter(reference => reference.path.length > 0);
}

export function formatFileReference({ path, startLine, endLine }: FileReference): string {
    const lines = startLine === undefined ? '' : endLine === undefined || endLine === startLine ? `#${startLine}` : `#${startLine}-${endLine}`;
    return `@${/[\s#"@]/.test(path) ? `"${path}"` : path}${lines}`;
}

export function extractLines(text: string, startLine: number, endLine: number): string {
    return text.split(/\r?\n/).slice(startLine - 1, endLine).join('\n');
}
