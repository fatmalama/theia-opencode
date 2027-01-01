/** What we remember about a chat. Saved with the chat, so it also survives a restart. */
export interface OpencodeChatState {
    /** The opencode session that answered each chat request. */
    sessions: Record<string, string>;
    /** The last chat request each opencode session has seen. */
    heads: Record<string, string>;
    /** Options picked for this chat, by option id. */
    config: Record<string, string>;
}

export const EMPTY_CHAT_STATE: OpencodeChatState = { sessions: {}, heads: {}, config: {} };

/**
 * Finds the opencode session to continue, given the earlier requests of the chat's current branch.
 *
 * Editing an earlier message starts a new branch. The old session then knows messages which are not part of
 * this branch, so it must not be continued.
 */
export function sessionToContinue(state: OpencodeChatState, earlierRequestIds: string[]): string | undefined {
    const last = earlierRequestIds.findLast(id => state.sessions[id] !== undefined);
    const session = last && state.sessions[last];
    return session && state.heads[session] === last ? session : undefined;
}

export function recordTurn(state: OpencodeChatState, requestId: string, sessionId: string): OpencodeChatState {
    return {
        ...state,
        sessions: { ...state.sessions, [requestId]: sessionId },
        heads: { ...state.heads, [sessionId]: requestId }
    };
}
