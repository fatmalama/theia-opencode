import { ConnectionHandler, RpcConnectionHandler } from '@theia/core';
import { ConnectionContainerModule } from '@theia/core/lib/node/messaging/connection-container-module';
import { ContainerModule } from '@theia/core/shared/inversify';
import { OPENCODE_SERVICE_PATH, OpencodeClient } from '../common/opencode-protocol.js';
import { OpencodeServiceImpl } from './opencode-service-impl.js';

const connectionModule = ConnectionContainerModule.create(({ bind }) => {
    bind(OpencodeServiceImpl).toSelf().inSingletonScope();
    bind(ConnectionHandler).toDynamicValue(({ container }) =>
        new RpcConnectionHandler<OpencodeClient>(OPENCODE_SERVICE_PATH, client => {
            const service = container.get(OpencodeServiceImpl);
            service.setClient(client);
            client.onDidCloseConnection(() => service.dispose());
            return service;
        })
    ).inSingletonScope();
});

export default new ContainerModule(bind => {
    bind(ConnectionContainerModule).toConstantValue(connectionModule);
});
