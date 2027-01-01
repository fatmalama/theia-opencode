import type {
    CreateElicitationRequest, CreateElicitationResponse, RequestPermissionRequest, RequestPermissionResponse, SessionNotification, SessionUpdate
} from '@agentclientprotocol/sdk';
import { Disposable, Emitter } from '@theia/core';
import { injectable } from '@theia/core/shared/inversify';
import type { OpencodeClient } from '../common/opencode-protocol.js';

/** Shows one running turn in a chat. */
export interface TurnHandler {
    update(update: SessionUpdate): void;
    requestPermission(request: RequestPermissionRequest): Promise<RequestPermissionResponse>;
    requestInput(request: CreateElicitationRequest): Promise<CreateElicitationResponse>;
}

/** Receives what opencode sends, and hands it to the chat turn it belongs to. */
@injectable()
export class OpencodeClientImpl implements OpencodeClient {

    protected readonly turns = new Map<string, TurnHandler>();

    protected readonly onUpdateEmitter = new Emitter<SessionNotification>();
    readonly onUpdate = this.onUpdateEmitter.event;

    protected readonly onDidStopEmitter = new Emitter<void>();
    readonly onDidStop = this.onDidStopEmitter.event;

    handleTurn(sessionId: string, handler: TurnHandler): Disposable {
        this.turns.set(sessionId, handler);
        return Disposable.create(() => {
            if (this.turns.get(sessionId) === handler) {
                this.turns.delete(sessionId);
            }
        });
    }

    notifyUpdate(notification: SessionNotification): void {
        this.onUpdateEmitter.fire(notification);
        this.turns.get(notification.sessionId)?.update(notification.update);
    }

    notifyStopped(): void {
        this.onDidStopEmitter.fire();
    }

    async requestPermission(request: RequestPermissionRequest): Promise<RequestPermissionResponse> {
        return this.turns.get(request.sessionId)?.requestPermission(request) ?? { outcome: { outcome: 'cancelled' } };
    }

    async requestInput(request: CreateElicitationRequest): Promise<CreateElicitationResponse> {
        const sessionId = 'sessionId' in request ? String(request.sessionId) : '';
        return this.turns.get(sessionId)?.requestInput(request) ?? { action: 'cancel' };
    }
}
