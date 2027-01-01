import 'reflect-metadata';
import type { RequestPermissionResponse, SessionNotification } from '@agentclientprotocol/sdk';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { failureOf, OpencodeClient } from '../common/opencode-protocol.js';
import { OpencodeProcess } from './opencode-process.js';
import { OpencodeServiceImpl } from './opencode-service-impl.js';

const fakeAgent = fileURLToPath(new URL('./fake-agent.js', import.meta.url));
const directory = { cwd: '/', additionalDirectories: [] };
const ask = (text: string) => [{ type: 'text' as const, text }];

class TestClient implements OpencodeClient {
    text = '';
    permission: () => Promise<RequestPermissionResponse> = () => Promise.reject(new Error('unexpected'));
    asked = Promise.withResolvers<void>();

    notifyUpdate({ update }: SessionNotification): void {
        if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
            this.text += update.content.text;
        }
    }
    stops = 0;
    notifyStopped(): void {
        this.stops++;
    }
    requestPermission(): Promise<RequestPermissionResponse> {
        this.asked.resolve();
        return this.permission();
    }
    async requestInput(): Promise<never> {
        throw new Error('unexpected');
    }
}

const running: OpencodeProcess[] = [];
async function start(client = new TestClient(), log?: string): Promise<{ client: TestClient, opencode: OpencodeProcess }> {
    const opencode = await OpencodeProcess.start({ command: process.execPath, args: [fakeAgent, ...log ? [log] : []] }, client);
    running.push(opencode);
    return { client, opencode };
}
afterEach(() => running.splice(0).forEach(opencode => opencode.kill()));

test('delivers every update, in order, before the turn ends', async () => {
    const { client, opencode } = await start();
    const { sessionId } = await opencode.openSession(directory);
    assert.equal((await opencode.prompt(sessionId, ask('hello'))).stopReason, 'end_turn');
    assert.equal(client.text, Array.from({ length: 200 }, (_, i) => `${i} `).join(''));
});

test('passes on the chosen permission', async () => {
    const { client, opencode } = await start();
    const { sessionId } = await opencode.openSession(directory);
    for (const optionId of ['once', 'reject']) {
        client.text = '';
        client.permission = async () => ({ outcome: { outcome: 'selected', optionId } });
        await opencode.prompt(sessionId, ask('permission'));
        assert.equal(client.text, optionId);
    }
});

test('never grants permission when the window cannot answer', async () => {
    const { client, opencode } = await start();
    const { sessionId } = await opencode.openSession(directory);
    await opencode.prompt(sessionId, ask('permission'));
    assert.equal(client.text, 'cancelled');
});

test('cancelling answers an open permission request', async () => {
    const { client, opencode } = await start();
    client.permission = () => new Promise(() => { });
    const { sessionId } = await opencode.openSession(directory);
    const turn = opencode.prompt(sessionId, ask('permission'));
    await client.asked.promise;
    await opencode.cancel(sessionId);
    assert.equal((await turn).stopReason, 'cancelled');
});

test('a new prompt waits for a cancelled turn to wind down', async () => {
    const { client, opencode } = await start();
    const { sessionId } = await opencode.openSession(directory);
    const first = opencode.prompt(sessionId, ask('wait'));
    await new Promise(resolve => setTimeout(resolve, 50));
    await opencode.cancel(sessionId);
    await opencode.prompt(sessionId, ask('hello'));
    assert.equal((await first).stopReason, 'cancelled');
    assert.ok(client.text.startsWith('wound down0 1 '));
});

test('reports a crash with its error output', async () => {
    const { opencode } = await start();
    const { sessionId } = await opencode.openSession(directory);
    await assert.rejects(opencode.prompt(sessionId, ask('crash')), (error: Error) =>
        failureOf(error) === 'stopped' && /exit code 3/.test(error.message) && /kaboom/.test(error.message));
    assert.equal(opencode.isStopped, true);
});

test('tells failures apart', async () => {
    const { opencode } = await start();
    const { sessionId } = await opencode.openSession(directory);
    await assert.rejects(opencode.prompt(sessionId, ask('auth')), error => failureOf(error) === 'auth-required');
    await assert.rejects(opencode.openSession({ ...directory, resume: 'gone' }), error => failureOf(error) === 'request');
    await assert.rejects(OpencodeProcess.start({ command: '/does/not/exist' }, new TestClient()), error => failureOf(error) === 'missing-executable');
});

test('gives up on an opencode that does not respond', async () => {
    process.env.FAKE_HANG = '1';
    try {
        await assert.rejects(OpencodeProcess.start({ command: process.execPath, args: [fakeAgent], startupTimeout: 500 }, new TestClient()),
            error => failureOf(error) === 'stopped');
    } finally {
        delete process.env.FAKE_HANG;
    }
});

test('removes only the sessions that were never used', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'theia-opencode-'));
    try {
        const log = join(folder, 'log');
        const { opencode } = await start(undefined, log);
        const used = await opencode.openSession(directory);
        await opencode.openSession({ ...directory, resume: 'old' });
        const unused = await opencode.openSession(directory);
        await opencode.prompt(used.sessionId, ask('hello'));
        await opencode.dispose();
        assert.equal(opencode.isStopped, true);
        assert.equal(readFileSync(log, 'utf8'), `${JSON.stringify({ deleted: unused.sessionId })}\n`);
    } finally {
        rmSync(folder, { recursive: true });
    }
});

test('tells the window when opencode crashed or was replaced, and starts it again', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'theia-opencode-'));
    const service = new OpencodeServiceImpl();
    try {
        const [first, second] = ['first', 'second'].map(name => join(folder, name));
        for (const executable of [first, second]) {
            writeFileSync(executable, `#!/bin/sh\nexec "${process.execPath}" "${fakeAgent}"\n`, { mode: 0o755 });
        }
        const client = new TestClient();
        service.setClient(client);
        const { sessionId } = await service.openSession({ ...directory, executable: first });
        await assert.rejects(service.prompt(sessionId, ask('crash')), error => failureOf(error) === 'stopped');
        assert.equal(client.stops, 1);
        assert.equal((await service.openSession({ ...directory, executable: first, resume: sessionId })).sessionId, sessionId);
        assert.equal(client.stops, 1);
        await service.openSession({ ...directory, executable: second });
        assert.equal(client.stops, 2);
    } finally {
        service.dispose();
        rmSync(folder, { recursive: true });
    }
});
