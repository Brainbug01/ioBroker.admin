"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.pushToUI = pushToUI;
/**
 * Push a message to a GUI client with `sendToUI` of the adapter.
 *
 * The js-controller throws at once - not in the returned promise - if the client is no longer registered, e.g. the
 * tab was closed in the meantime. The throw and a rejection both go to `onError`, so a closed tab cannot stop the
 * adapter.
 *
 * @param adapter the adapter
 * @param options the client and the data
 * @param onError called if the message cannot be delivered
 */
function pushToUI(adapter, options, onError) {
    try {
        adapter.sendToUI(options).catch(onError);
    }
    catch (error) {
        onError(error);
    }
}
//# sourceMappingURL=uiPush.js.map