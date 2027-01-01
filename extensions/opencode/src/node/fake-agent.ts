/** An ACP agent for the tests. What it does depends on the text of the prompt. */
import { agent, methods, ndJsonStream, PROTOCOL_VERSION, RequestError } from '@agentclientprotocol/sdk';
import { appendFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';

const log = (entry: unknown) => process.argv[2] && appendFileSync(process.argv[2], `${JSON.stringify(entry)}\n`);
let count = 0;
const cancels = new Map<string, () => void>();

agent({ name: 'fake' })
    .onRequest(methods.agent.initialize, () => {
        if (process.env.FAKE_HANG) {
            return new Promise(() => { });
        }
        return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} };
    })
    .onRequest(methods.agent.session.new, () => ({ sessionId: `s${++count}`, configOptions: [] }))
    .onRequest(methods.agent.session.resume, ({ params }) => {
        if (params.sessionId === 'gone') {
            throw new RequestError(-32602, 'no such session');
        }
        return { configOptions: [] };
    })
    .onRequest(methods.agent.session.delete, ({ params }) => {
        log({ deleted: params.sessionId });
    })
    .onNotification(methods.agent.session.cancel, ({ params }) => cancels.get(params.sessionId)?.())
    .onRequest(methods.agent.session.prompt, async ({ params: { sessionId, prompt }, client }) => {
        const text = prompt[0].type === 'text' ? prompt[0].text : '';
        const say = (reply: string) => client.notify(methods.client.session.update, {
            sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } }
        });
        switch (text) {
            case 'crash':
                process.stderr.write('kaboom\n');
                setTimeout(() => process.exit(3), 20);
                return new Promise(() => { });
            case 'auth':
                throw new RequestError(-32000, 'login needed');
            case 'permission': {
                const { outcome } = await client.request(methods.client.session.requestPermission, {
                    sessionId,
                    toolCall: { toolCallId: 't1', title: 'Edit a.ts' },
                    options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }]
                });
                await say(outcome.outcome === 'selected' ? outcome.optionId : outcome.outcome);
                return { stopReason: outcome.outcome === 'cancelled' ? 'cancelled' : 'end_turn' };
            }
            case 'wait':
                await new Promise<void>(resolve => cancels.set(sessionId, resolve));
                await new Promise(resolve => setTimeout(resolve, 50));
                await say('wound down');
                return { stopReason: 'cancelled' };
            default:
                for (let i = 0; i < 200; i++) {
                    await say(`${i} `);
                }
                return { stopReason: 'end_turn' };
        }
    })
    .connect(ndJsonStream(
        Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
        Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>
    ));
