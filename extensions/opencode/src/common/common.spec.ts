import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EMPTY_CHAT_STATE, recordTurn, sessionToContinue } from './chat-state.js';
import { extractLines, formatFileReference, parseFileReferences } from './file-references.js';
import { isSettled, updateToolCall } from './tool-call-view.js';

test('finds file references in a prompt', () => {
    assert.deepEqual(parseFileReferences('fix @src/a.ts#10-20, (@b.ts) and @"my file.ts"#3 but see @c.ts.'), [
        { path: 'src/a.ts', startLine: 10, endLine: 20 },
        { path: 'b.ts' },
        { path: 'my file.ts', startLine: 3, endLine: 3 },
        { path: 'c.ts' }
    ]);
    assert.deepEqual(parseFileReferences('mail me@example.com'), []);
});

test('formats references so that they can be parsed again', () => {
    for (const reference of [{ path: 'a.ts' }, { path: 'a b.ts', startLine: 2, endLine: 2 }, { path: 'x/@y.ts', startLine: 1, endLine: 9 }]) {
        assert.deepEqual(parseFileReferences(formatFileReference(reference)), [reference]);
    }
    assert.equal(extractLines('a\r\nb\nc', 2, 3), 'b\nc');
});

test('continues a session until the chat branches', () => {
    let state = recordTurn(EMPTY_CHAT_STATE, 'r1', 's1');
    state = recordTurn(state, 'r2', 's1');
    assert.equal(sessionToContinue(state, ['r1', 'r2']), 's1');
    assert.equal(sessionToContinue(state, ['r1', 'r2', 'failed-early']), 's1');
    assert.equal(sessionToContinue(state, ['r1']), undefined, 'r2 was edited, and s1 has already seen it');
    assert.equal(sessionToContinue(state, []), undefined);
    state = recordTurn(state, 'r2b', 's2');
    assert.equal(sessionToContinue(state, ['r1', 'r2b']), 's2');
    assert.equal(sessionToContinue(state, ['r1', 'r2']), 's1', 'switching back to the old branch');
});

test('keeps a diff preview that the final update leaves out', () => {
    let view = updateToolCall(undefined, { toolCallId: 't', title: 'Edit a.ts', kind: 'edit', content: [{ type: 'diff', path: '/a.ts', oldText: 'a', newText: 'b' }] });
    assert.equal(isSettled(view), false);
    view = updateToolCall(view, { toolCallId: 't', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'done' } }] });
    assert.equal(isSettled(view), true);
    assert.deepEqual([view.title, view.output, view.diffs.length], ['Edit a.ts', 'done', 1]);
    assert.ok(updateToolCall(view, { toolCallId: 't', content: [{ type: 'content', content: { type: 'text', text: 'x'.repeat(50_000) } }] }).output.length < 21_000);
});
