"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.VoiceServer = exports.VOICE_FILES = exports.VOICE_PATH = exports.VOICE_IDLE_MS = void 0;
/**
 * The HTTPS server of Mio. A browser gives the microphone only to a page of a secure origin: when admin runs over plain
 * HTTP, the health page asks for this server and opens its page, the voice mode of Mio (`voicePage.ts`), in a tab of
 * its own. The server serves only that page and its script and style, with the certificates of admin (the self-signed
 * one of ioBroker if none is chosen), and stops when nobody used it for a while.
 */
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const node_https_1 = require("node:https");
const webserver_1 = require("@iobroker/webserver");
const voicePage_1 = require("./voicePage");
/** The server stops this long after the last request; an open page asks every minute */
exports.VOICE_IDLE_MS = 15 * 60_000;
/** Where the page is */
exports.VOICE_PATH = '/mio-voice';
/** Where the build puts the script and the style of the page: `adminWww/mio-voice` */
exports.VOICE_FILES = (0, node_path_1.join)(__dirname, '..', '..', '..', 'adminWww', 'mio-voice');
/** The files of the page, with their types */
const FILES = {
    'voice.js': 'text/javascript; charset=utf-8',
    'voice.css': 'text/css; charset=utf-8',
};
class VoiceServer {
    adapter;
    files;
    server = null;
    port = 0;
    starting = null;
    idleTimer = null;
    stopTracking = null;
    /**
     * @param adapter the admin adapter
     * @param files where the script and the style of the page are
     */
    constructor(adapter, files = exports.VOICE_FILES) {
        this.adapter = adapter;
        this.files = files;
    }
    /**
     * Start the server on this port, if it does not run there already
     *
     * @param port the port from the settings of Mio
     * @returns the port it listens on
     */
    start(port) {
        if (this.server && this.port === port) {
            this.touch();
            return Promise.resolve(port);
        }
        if (this.starting) {
            return this.starting.then(running => (running === port ? running : this.start(port)));
        }
        this.starting = this.listen(port).finally(() => {
            this.starting = null;
        });
        return this.starting;
    }
    /** Stop the server */
    stop() {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
        if (this.server) {
            this.adapter.log.info(`Mio: his HTTPS page on port ${this.port} stops`);
            this.server.close();
            this.server.closeAllConnections?.();
            this.server = null;
        }
        this.stopTracking?.();
        this.stopTracking = null;
        this.port = 0;
    }
    async listen(port) {
        this.stop();
        const config = this.adapter.config;
        const [certificates] = await this.adapter.getCertificatesAsync(config.certPublic || 'defaultPublic', config.certPrivate || 'defaultPrivate', config.certChained || '');
        if (!certificates?.key || !certificates.cert) {
            throw new Error('No certificate for HTTPS: check the certificates in the system settings');
        }
        const server = (0, node_https_1.createServer)({ key: certificates.key, cert: certificates.cert, ca: certificates.ca || undefined }, (req, res) => this.handle(req, res));
        await new Promise((resolve, reject) => {
            server.once('error', (error) => reject(new Error(error.code === 'EADDRINUSE'
                ? `Port ${port} is in use: choose another port for the microphone in the settings of Mio`
                : error.message)));
            server.listen(port, config.bind && config.bind !== '0.0.0.0' ? config.bind : undefined, () => resolve());
        });
        server.on('error', error => this.adapter.log.warn(`Mio: HTTPS page: ${error.message}`));
        this.server = server;
        this.port = port;
        this.stopTracking = (0, webserver_1.trackUsedPort)(this.adapter, server);
        this.adapter.log.info(`Mio: his HTTPS page listens on port ${port}`);
        this.touch();
        return port;
    }
    /** Somebody uses the server: it stops later */
    touch() {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
        }
        this.idleTimer = setTimeout(() => this.stop(), exports.VOICE_IDLE_MS);
    }
    handle(req, res) {
        const path = (req.url || '/').split('?')[0];
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405, { Allow: 'GET, HEAD' }).end();
            return;
        }
        this.touch();
        if (path === '/ping') {
            res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
            return;
        }
        const head = req.method === 'HEAD';
        if (path === exports.VOICE_PATH) {
            res.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'no-store',
                'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
                'Permissions-Policy': 'microphone=(self)',
                'Referrer-Policy': 'no-referrer',
                'X-Content-Type-Options': 'nosniff',
            });
            res.end(head ? undefined : (0, voicePage_1.voicePage)(exports.VOICE_PATH));
            return;
        }
        const name = path.startsWith(`${exports.VOICE_PATH}/`) ? path.substring(exports.VOICE_PATH.length + 1) : '';
        const type = Object.prototype.hasOwnProperty.call(FILES, name) ? FILES[name] : '';
        if (!type) {
            res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
            return;
        }
        (0, promises_1.readFile)((0, node_path_1.join)(this.files, name)).then(data => {
            res.writeHead(200, {
                'Content-Type': type,
                'Cache-Control': 'no-cache',
                'X-Content-Type-Options': 'nosniff',
            });
            res.end(head ? undefined : data);
        }, () => res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not built'));
    }
}
exports.VoiceServer = VoiceServer;
//# sourceMappingURL=voiceServer.js.map