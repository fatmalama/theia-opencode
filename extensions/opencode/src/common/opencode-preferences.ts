import { PreferenceSchema, PreferenceScope } from '@theia/core/lib/common/preferences';
import { OPENCODE_EXECUTABLE_PREF } from './opencode-protocol.js';

export const OpencodePreferenceSchema: PreferenceSchema = {
    // A project must not be able to choose which program is run.
    scope: PreferenceScope.User,
    properties: {
        [OPENCODE_EXECUTABLE_PREF]: {
            type: 'string',
            default: '',
            description: 'Path of the opencode executable. Leave empty to use the one on the PATH.'
        }
    }
};
