import type {
    AvailableCommand,
    ContentBlock,
    CreateElicitationRequest,
    CreateElicitationResponse,
    PromptResponse,
    RequestPermissionRequest,
    RequestPermissionResponse,
    SessionConfigOption,
    SessionNotification
} from '@agentclientprotocol/sdk';
import { ApplicationError } from '@theia/core/lib/common/application-error';

export const OPENCODE_SERVICE_PATH = '/services/opencode';

export const OPENCODE_AGENT_ID = 'opencode';
export const OPENCODE_EXECUTABLE_PREF = 'opencode.executablePath';

/** Why an opencode call failed, so the UI can say what to do about it. */
export type OpencodeFailure = 'missing-executable' | 'auth-required' | 'stopped' | 'request';

export const OpencodeError = ApplicationError.declare(-41800, (message: string, failure: OpencodeFailure) => ({
    message,
    data: { failure }
}));

export function failureOf(error: unknown): OpencodeFailure | undefined {
    return typeof error === 'object' && error !== null && OpencodeError.is(error) ? error.data.failure : undefined;
}

export interface OpenSessionRequest {
    /** Absolute path of the folder opencode works in. */
    cwd: string;
    /** Further workspace roots. */
    additionalDirectories: string[];
    /** An earlier opencode session to continue. */
    resume?: string;
    /** Overrides the `opencode` found on the PATH. */
    executable?: string;
}

export interface OpencodeSession {
    sessionId: string;
    configOptions: SessionConfigOption[];
    commands: AvailableCommand[];
}

export const OpencodeService = Symbol('OpencodeService');
export interface OpencodeService {
    openSession(request: OpenSessionRequest): Promise<OpencodeSession>;
    /** Resolves when the turn ends. Everything before that arrives through {@link OpencodeClient.notifyUpdate}. */
    prompt(sessionId: string, prompt: ContentBlock[]): Promise<PromptResponse>;
    cancel(sessionId: string): Promise<void>;
    setConfigOption(sessionId: string, configId: string, value: string): Promise<SessionConfigOption[]>;
}

export const OpencodeClient = Symbol('OpencodeClient');
export interface OpencodeClient {
    notifyUpdate(notification: SessionNotification): void;
    /** opencode has stopped or was replaced. Its sessions are closed, but can be resumed. */
    notifyStopped(): void;
    requestPermission(request: RequestPermissionRequest): Promise<RequestPermissionResponse>;
    requestInput(request: CreateElicitationRequest): Promise<CreateElicitationResponse>;
}
