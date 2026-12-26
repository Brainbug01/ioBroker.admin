"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getSocketSettings = getSocketSettings;
/**
 * Settings of the socket of admin, from the configuration of the instance
 *
 * @param config configuration of the admin instance
 * @param secret secret of the sessions
 */
function getSocketSettings(config, secret) {
    return {
        language: config.language,
        defaultUser: config.defaultUser,
        ttl: config.ttl,
        secure: config.secure,
        auth: config.auth,
        port: config.port,
        secret,
        // the socket reads the option here: in the options of `start()` it only reaches passport, which is not used
        noBasicAuth: config.noBasicAuth,
    };
}
//# sourceMappingURL=socketSettings.js.map