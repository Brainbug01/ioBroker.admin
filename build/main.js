"use strict";
/**
 *      Admin backend
 *
 *      Controls Adapter-Processes
 *
 *      Copyright 2014-2026 Denis Haev <dogafox@gmail.com>,
 *      MIT License
 *
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const semver = __importStar(require("semver"));
const axios_1 = __importDefault(require("axios"));
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const node_path_1 = require("node:path");
const node_crypto_1 = require("node:crypto");
const adapter_core_1 = require("@iobroker/adapter-core");
const socket_classes_1 = require("@iobroker/socket-classes");
const ws_server_1 = require("@iobroker/ws-server");
const translations_1 = require("./lib/translations");
const web_1 = __importDefault(require("./lib/web"));
const checkLinuxPass_1 = require("./lib/checkLinuxPass");
const plugin_docker_1 = require("@iobroker/plugin-docker");
const checkDocker_1 = require("./lib/checkDocker");
const socketSettings_1 = require("./lib/socketSettings");
const repositories_1 = require("./lib/repositories");
const objectFixes_1 = require("./lib/objectFixes");
const mcpClientManager_1 = require("./lib/chat/mcpClientManager");
const chatOrchestrator_1 = require("./lib/chat/chatOrchestrator");
const ai_core_1 = require("@iobroker/ai-core");
const logSearch_1 = require("./lib/logSearch");
const stateUsages_1 = require("./lib/stateUsages");
const uiPush_1 = require("./lib/uiPush");
const adapters_1 = require("./lib/health/adapters");
const monitor_1 = require("./lib/health/monitor");
const report_1 = require("./lib/health/report");
const voiceServer_1 = require("./lib/health/voiceServer");
const disk_1 = require("./lib/health/disk");
const mio_1 = require("./lib/health/mio");
const adapterName = JSON.parse((0, node_fs_1.readFileSync)((0, node_path_1.join)(__dirname, '..', 'package.json'), { encoding: 'utf-8' }))
    .name.split('.')
    .pop();
const { getInstalledInfo } = adapter_core_1.commonTools;
const ONE_HOUR_MS = 3_600_000;
/**
 * `repoReadTime` of a repository that is at most this much older than `ts` of `system.repositories` is the
 * time of the last read already: it was written by admin, together with the object.
 */
const REPO_READ_TIME_TOLERANCE_MS = 10_000;
/** How long another host may take to answer a request of the log search, e.g. to send a big log file */
const LOG_SEARCH_HOST_TIMEOUT_MS = 60_000;
/** How long another host may take to tell whether it supports a feature */
const FEATURE_CHECK_TIMEOUT_MS = 5_000;
/** How long another host may take to check Docker. Its js-controller gives up after 20 seconds itself. */
const DOCKER_CHECK_HOST_TIMEOUT_MS = 30_000;
const ERROR_PERMISSION = 'permissionError';
/** The answer to the health page and to Mio if the health is switched off, e.g. to a page that is still open */
const HEALTH_DISABLED = 'The system health is switched off in the settings of this admin instance';
/** Instance-message type for pushed answers of a long request. Shared verbatim with the frontend. */
const UI_PUSH_MESSAGE_TYPE = 'pushedAnswer';
/**
 * The `chat:*` commands that reach the tools, an AI endpoint or the configuration of the assistant,
 * and therefore only run for a known GUI session. `chat:getProviders` - the names of the stored AI
 * credentials, without a single secret - is the only one left open.
 */
const CHAT_COMMANDS_NEEDING_SESSION = [
    'chat:send',
    'chat:getTools',
    'chat:callTool',
    'chat:testConnection',
    'chat:getMcpInfo',
];
/** Refusal for the operations that require the `execute` right - the one `cmdExec` is checked against. */
const CHAT_NO_EXECUTE_RIGHTS = 'No permission: this requires the "execute" right, the same one a command on the host needs';
const CURRENT_MAX_MAJOR_NODEJS = 22;
const CURRENT_MAX_MAJOR_NPM = 10;
/** How often the reminder about a not recommended Node.js version is repeated for one host */
const NODE_RECOMMENDED_REMINDER_MS = 7 * 24 * ONE_HOUR_MS;
/** What the page asks to delete on the disk: lists of paths by kind, anything else is dropped */
function cleanSelection(selection) {
    const result = {};
    if (!selection || typeof selection !== 'object') {
        return result;
    }
    for (const key of disk_1.CLEANUP_KEYS) {
        const list = selection[key];
        if (Array.isArray(list)) {
            result[key] = list.filter((id) => typeof id === 'string').slice(0, 10_000);
        }
    }
    return result;
}
/** If this process runs in a container (Docker, or Podman) */
function isRunningInDocker() {
    return (0, node_fs_1.existsSync)('/.dockerenv') || (0, node_fs_1.existsSync)('/run/.containerenv');
}
/**
 * Detect whether this process runs on a CI system (GitHub Actions, Travis, AppVeyor or anything else that sets `CI`).
 * Same detection as used by the Sentry plugin of the js-controller.
 */
function isCiSystem() {
    const ci = process.env.CI;
    if (ci && ci !== 'false' && ci !== '0') {
        return true;
    }
    return !!(process.env.GITHUB_ACTIONS || process.env.TRAVIS || process.env.APPVEYOR);
}
let socket;
let webServer;
let lastRepoUpdate;
// Cache of objects
let objects = {};
const secret = 'Zgfr56gFe87jJOM'; // Will be generated by first start
let systemLanguage = 'en';
/**
 * `system.repositories` as the browsers get it when it changes: of the content of every repository only
 * `_repoInfo`, like `getCompactSystemRepositories` answers. The whole object - 10 MB and more with the beta
 * repository - went to every open admin page with each update of the repository, which only takes it as
 * the sign to read what it needs anew. js-controller 8 keeps the content in files and `_repoInfo` as
 * `repoInfo` in the entry, so its entries are passed on as they are.
 *
 * A new object is built: `obj` is the one in the objects in memory.
 *
 * @param obj the new `system.repositories`
 */
function toCompactRepositoriesEvent(obj) {
    const repositories = {};
    for (const [name, repo] of Object.entries(obj.native?.repositories || {})) {
        repositories[name] = repo?.json ? { ...repo, json: { _repoInfo: repo.json._repoInfo } } : repo;
    }
    return { ...obj, native: { ...obj.native, repositories } };
}
/**
 * Readable text of an error thrown by axios: the response body if the server answered, else message or code
 *
 * @param e the caught error
 */
function getRequestErrorText(e) {
    const error = e;
    return error.response ? String(error.response.data) : `${error.message || error.code}`;
}
class Admin extends adapter_core_1.Adapter {
    /** secret used for the socket connection */
    secret = '';
    /** Timer to update the repository */
    timerRepo;
    updaterTimeout;
    ratingTimeout;
    timerNews;
    _tasks = [];
    changedPasswords = [];
    /**
     * In-process ioBroker/mcp-server connections backing the chat helper, one per ioBroker user, so
     * every tool call runs under the ACLs of the user who asked. Created on their first chat message.
     */
    mcpChats = new Map();
    /** The AI keys of the central credential store - only entries of type `ai` are handed out */
    aiCredentials = new ai_core_1.AiCredentialStore(this);
    /** True if the adapter runs on a CI system (GitHub Actions, Travis, AppVeyor, ...). See `sendToHost` */
    ciSystem = isCiSystem();
    /** Where the log files of this host are. Found at the first search in the Log tab */
    logLocation = null;
    /** Resolved when `getData()` has read all objects into memory (`objects`). Never rejects */
    objectsLoaded = null;
    /**
     * GUI sessions, by the secret this adapter handed out when the page subscribed for pushed answers.
     *
     * A `chat:send` or `admin:searchLogs` message carries the secret as `uiSession`; the message itself
     * has neither a socket id nor a user, so this map is the only thing that ties a request back to the
     * browser tab that sent it - and to the ioBroker user behind it. The secret is generated here and
     * never by the caller: a page may only ever name a session it was given.
     */
    uiPushSessions = new Map();
    /** Mio, who watches the health of the system. Not there if he is switched off (`native.disableHealth`) */
    health = null;
    /** The HTTPS page for the microphone of Mio, while somebody talks with him */
    voiceServer = null;
    /** What the AI said about the states of the system that pages showed */
    mioSummaries = new mio_1.SummaryCache();
    constructor(options = {}) {
        options = {
            ...options,
            name: adapterName, // adapter name
            logTransporter: true, // receive the logs
            systemConfig: true,
            install: () => void null,
            /*
             * The GUI subscribes here so that the answer of a long request can be *pushed* to it. A turn
             * of the assistant (the LLM plus its tool rounds) and a search through the log files of
             * another host regularly run longer than 30 s, and `@iobroker/ws` answers every socket
             * callback with the string "timeout" after exactly that (socket.io.js:
             * `Date.now() + 30_000`). The answer then arrived in a dead callback: an empty chat, a
             * search that never ends, and nothing in any log. So the page gets an immediate
             * acknowledgement and the result later as an instance message.
             */
            uiClientSubscribe: (info) => this.onUiClientSubscribe(info),
            uiClientUnsubscribe: (info) => this.onUiClientUnsubscribe(info),
        };
        super(options);
        this.on('objectChange', this.onObjectChange);
        this.on('stateChange', this.onStateChange);
        this.on('ready', this.onReady);
        this.on('message', this.onMessage);
        this.on('unload', this.onUnload);
        this.on('fileChange', this.onFileChange);
        this.on('log', this.onLog);
    }
    /**
     * Is called if a subscribed object changes
     *
     * @param id object ID that changed
     * @param obj the changed object value
     */
    onObjectChange = (id, obj) => {
        if (obj) {
            if (id === 'system.repositories') {
                // before it goes into the objects in memory, which the GUI reads right after the update
                this.stampRepositoryReadTime(obj);
            }
            objects[id] = obj;
            if (id === 'system.config' && !this.config.language) {
                if (obj.common?.language) {
                    systemLanguage = obj.common.language;
                    webServer?.setLanguage(systemLanguage);
                }
            }
            if (id === 'system.repositories' || id.match(/^system\.adapter\.[^.]+$/)) {
                if (this.updaterTimeout) {
                    this.clearTimeout(this.updaterTimeout);
                }
                this.updaterTimeout = this.setTimeout(() => {
                    this.updaterTimeout = undefined;
                    void this.writeUpdateInfo();
                }, 5_000);
            }
        }
        else {
            // console.log('objectDeleted: ' + id);
            if (objects[id]) {
                delete objects[id];
            }
        }
        // TODO Build in some threshold of messages
        socket?.objectChange(id, id === 'system.repositories' && obj ? toCompactRepositoriesEvent(obj) : obj);
    };
    /**
     * Is called if a subscribed state was changed
     *
     * @param id state ID that changed
     * @param state the changed state value
     */
    onStateChange = (id, state) => {
        if (id === `system.adapter.${this.namespace}.plugins.sentry.enabled`) {
            webServer.resetIndexHtml();
        }
        socket?.stateChange(id, state);
    };
    onFileChange = (id, fileName, size) => {
        socket?.fileChange(id, fileName, size);
    };
    /**
     * Is called when databases are connected and adapter received configuration.
     */
    onReady = async () => {
        if (this.ciSystem) {
            this.log.info('CI system detected: requests to hosts that are not running will be answered immediately with a timeout error');
        }
        const systemConfig = await this.getForeignObjectAsync('system.config');
        if (systemConfig) {
            systemConfig.native = systemConfig.native || {};
            if (this.config.language) {
                systemLanguage = this.config.language;
            }
            else if (systemConfig.common?.language) {
                systemLanguage = systemConfig.common.language;
            }
            adapter_core_1.I18n.init(__dirname, systemLanguage).catch(e => this.log.error(`Cannot init i18n: ${e}`));
            if (!systemConfig.native.secret) {
                (0, node_crypto_1.randomBytes)(24, (_ex, buf) => {
                    this.secret = buf.toString('hex');
                    this.extendForeignObject('system.config', { native: { secret: this.secret } }).catch(e => this.log.error(`Cannot set secret: ${e}`));
                    this.init();
                });
            }
            else {
                this.secret = systemConfig.native.secret;
                this.init();
            }
        }
        else {
            this.secret = secret;
            this.log.error('Cannot find object system.config');
        }
    };
    /**
     * Lazily create the in-process MCP connection backing the chat helper, for one ioBroker user.
     *
     * Every tool call runs under the ACLs of the user whose browser session asked, so the assistant can
     * never read or write more than that user may - it used to run as `system.user.admin` for everyone.
     * One connection per user is kept, which is cheap: the MCP server is in-process, without a port.
     *
     * `allowSetState` is enabled so the `set_state`/`set_states` tools exist; the orchestrator only
     * offers them in "act" mode and only runs them after explicit per-action confirmation (and the
     * state ACLs of the user still apply). Raw object/file changes stay disabled — state creation goes
     * through the namespace-guarded admin-local `create_user_state` tool instead.
     *
     * @param user the ioBroker user the tools run as, e.g. `system.user.admin`
     */
    getMcpChat(user) {
        let manager = this.mcpChats.get(user);
        if (!manager) {
            manager = new mcpClientManager_1.McpClientManager(this, {
                defaultUser: user,
                language: systemLanguage,
                allowSetState: true,
                allowObjectChange: false,
            });
            this.mcpChats.set(user, manager);
        }
        return manager;
    }
    /**
     * Some message was sent to this instance over the message box. Used by email, pushover, text2speech, ...
     * Using this method requires the "common.messagebox" property to be set to true in io-package.json
     *
     * @param obj the message object
     */
    onMessage = (obj) => {
        if (!obj) {
            return;
        }
        if (obj.command === 'im') {
            // if not instance message
            socket.publishInstanceMessageAll(obj.from, obj.message.m, obj.message.s, obj.message.d);
        }
        else {
            if (obj.command === 'checkFiles') {
                if (typeof obj.message === 'string') {
                    if (obj.callback) {
                        try {
                            this.sendTo(obj.from, obj.command, { result: (0, node_fs_1.existsSync)(obj.message) }, obj.callback);
                        }
                        catch (e) {
                            this.sendTo(obj.from, obj.command, { error: e.message }, obj.callback);
                        }
                    }
                    return;
                }
                if (Array.isArray(obj.message)) {
                    const result = {};
                    for (let f = 0; f < obj.message.length; f++) {
                        try {
                            result[obj.message[f]] = (0, node_fs_1.existsSync)(obj.message[f]);
                        }
                        catch (e) {
                            result[obj.message[f]] = e.message;
                        }
                    }
                    return obj.callback && this.sendTo(obj.from, obj.command, result, obj.callback);
                }
            }
            if (obj.command === 'autocomplete') {
                // just for test
                return (obj.callback &&
                    this.sendTo(obj.from, obj.command, [
                        { value: 1, label: 'first' },
                        { value: 2, label: 'second' },
                    ], obj.callback));
            }
            if (obj.command === 'selectSendTo') {
                this.log.info(`SelectSendTo: ${JSON.stringify(obj.message)}`);
                // just for test
                return (obj.callback &&
                    this.sendTo(obj.from, obj.command, [
                        { label: 'Afghanistan', value: 'AF' },
                        { label: 'Åland Islands', value: 'AX' },
                        { label: 'Albania', value: 'AL' },
                    ], obj.callback));
            }
            if (obj.command === 'url') {
                this.log.info(`url: ${JSON.stringify(obj.message)}`);
                // just for test
                if (obj.callback) {
                    this.sendTo(obj.from, obj.command, { openUrl: obj.message._origin, saveConfig: true }, obj.callback);
                }
                return;
            }
            if (obj.command === 'admin:searchLogs') {
                void this.processLogSearch(obj);
                return;
            }
            if (obj.command === 'admin:getStateUsages') {
                void this.processStateUsages(obj);
                return;
            }
            if (obj.command === 'admin:health') {
                void this.processHealth(obj);
                return;
            }
            if (obj.command === 'admin:mio') {
                void this.processMio(obj);
                return;
            }
            if (obj.command === 'admin:disk') {
                void this.processDisk(obj);
                return;
            }
            if (obj.command.startsWith('admin:')) {
                return this.processNotificationsGui(obj);
            }
            if (obj.command.startsWith('test:')) {
                // just for test
                this.log.info(`test: ${JSON.stringify(obj.message)}`);
                return;
            }
            if (obj.command === 'checkDocker') {
                void this.processCheckDocker(obj);
                return;
            }
            if (obj.command.startsWith('chat:')) {
                this.processChatMessage(obj).catch(error => this.log.error(`Error by chat processing: ${error}`));
                return;
            }
            if (webServer?.processMessage(obj)) {
                return;
            }
        }
        socket?.sendCommand(obj);
    };
    /**
     * Handle `admin:searchLogs` from the Log tab: search the log files of a host.
     *
     * The message holds the host - without it the one this instance runs on - and the filters of the tab:
     * `hours`, `level` (this one and the more severe ones), `source`, `text` and `maxRows`.
     *
     * @param obj the message object
     */
    async processLogSearch(obj) {
        const message = obj.message && typeof obj.message === 'object' ? obj.message : {};
        let response;
        /*
         * The log files of a host, read from its disk. They hold whatever any adapter ever logged -
         * tokens, passwords in a stack trace, the contents of a request - so this needs the right that
         * reading the log over the socket needs (`readLogs`: "other"."execute"). The message itself
         * names no user, so the identity comes from the GUI session that subscribed for pushed answers;
         * without one there is nobody to check, and the search is refused.
         */
        // Searching the files of another host can take longer than a socket callback lives, so the
        // answer is pushed if the Log tab asked for it. See `buildPushResponder` - building it releases
        // the callback, so it happens once for every way out of this function.
        const respond = this.buildPushResponder(obj);
        const session = this.getUiSession(obj);
        if (!session?.user) {
            respond({ error: 'The log search can only be used from a subscribed admin GUI session' });
            return;
        }
        if (!session.mayExecute) {
            respond({ error: 'No permission: searching the log files requires the "execute" right' });
            return;
        }
        try {
            const host = typeof message.host === 'string' && message.host
                ? message.host.replace(/^system\.host\./, '')
                : this.host;
            const filters = {
                hours: Number(message.hours),
                level: logSearch_1.LOG_LEVELS.includes(message.level) ? message.level : undefined,
                source: typeof message.source === 'string' ? message.source : undefined,
                text: typeof message.text === 'string' ? message.text : undefined,
                maxRows: Number(message.maxRows),
            };
            response =
                host === this.host
                    ? await (0, logSearch_1.searchLogFiles)({ files: this.getLocalLogFiles(), ...filters })
                    : await this.searchRemoteLogFiles(host, filters);
        }
        catch (error) {
            response = { error: error.message };
        }
        respond(response);
    }
    /**
     * Handle `admin:getStateUsages` from the objects tab: where states and objects are used (scripts, views, scenes,
     * aliases, enums, ...). See `collectStateUsages`.
     *
     * The message holds `ids` - without them all usages are collected - and `lang`, the language of the texts.
     * The answer names scripts, views and so on, so only administrators get it; the user comes from the GUI
     * session, as with the log search, and is passed on to the asked instances.
     *
     * @param obj the message object
     */
    async processStateUsages(obj) {
        const respond = this.buildPushResponder(obj);
        const session = this.getUiSession(obj);
        if (!session?.user) {
            respond({ error: 'The usages can only be requested from a subscribed admin GUI session' });
            return;
        }
        try {
            if (!(await (0, stateUsages_1.isAdministrator)(this, session.user))) {
                respond({ error: 'No permission: only administrators may see where states are used' });
                return;
            }
            const message = obj.message && typeof obj.message === 'object' ? obj.message : {};
            const ids = Array.isArray(message.ids)
                ? message.ids.filter((id) => typeof id === 'string' && !!id)
                : undefined;
            const lang = (typeof message.lang === 'string' ? message.lang : systemLanguage);
            respond(await (0, stateUsages_1.collectStateUsages)(this, { ids, lang, user: session.user }, text => {
                const translated = adapter_core_1.I18n.getTranslatedObject(text);
                return translated[lang] || translated.en || text;
            }));
        }
        catch (error) {
            respond({ error: error.message });
        }
    }
    /**
     * Handle `admin:health` from the GUI: what Mio found, a new deep check, and the settings of the system health.
     *
     * The message holds `cmd`: `get` (the default) answers at once, `check` when the deep check is done, `settings`
     * changes the settings with `change` (see `SettingsChange`). Only administrators may change them, so the user must
     * come from a GUI session; reading is open to everyone who may send messages to admin, as the states are.
     *
     * @param obj the message object
     */
    async processHealth(obj) {
        const respond = this.buildPushResponder(obj);
        const monitor = this.health;
        if (!monitor) {
            respond({ error: this.config.disableHealth ? HEALTH_DISABLED : 'The system health is not watched yet' });
            return;
        }
        const message = (obj.message && typeof obj.message === 'object' ? obj.message : {});
        try {
            const user = this.getUiSession(obj)?.user;
            const canChange = !!user && (await (0, stateUsages_1.isAdministrator)(this, user));
            respond(await monitor.handle(message, canChange));
        }
        catch (error) {
            respond({ error: error instanceof Error ? error.message : String(error) });
        }
    }
    /**
     * Handle `admin:disk` from the health page: free up disk space.
     *
     * - `scan` `{host?}`: what can go on a host, answers a `DiskReport`. Admin looks at the disk of its own host itself;
     *   for another host it answers the commands for the shell, with the folders that the object of the host tells.
     * - `clean` `{selection}`: delete the chosen files and folders on the host of this instance, answers
     *   `{freed, deleted, errors, report}` with the report after it.
     *
     * Only for administrators: the names of the backups and files are nobody else's business, deleting them even less.
     *
     * @param obj the message object
     */
    async processDisk(obj) {
        const respond = this.buildPushResponder(obj);
        const fail = (error) => respond({ error: error instanceof Error ? error.message : String(error) });
        const user = this.getUiSession(obj)?.user;
        if (!user || !(await (0, stateUsages_1.isAdministrator)(this, user))) {
            fail('Only an administrator may free up disk space');
            return;
        }
        const message = (obj.message && typeof obj.message === 'object' ? obj.message : {});
        const host = typeof message.host === 'string' && message.host ? message.host.replace(/^system\.host\./, '') : this.host;
        try {
            if (message.cmd === 'scan') {
                respond({ ...(host === this.host ? await (0, disk_1.scanDisk)(this.diskContext()) : await this.remoteDisk(host)) });
            }
            else if (message.cmd === 'clean') {
                if (host !== this.host) {
                    fail(`Admin deletes only on its own host ${this.host}`);
                    return;
                }
                const result = await (0, disk_1.cleanDisk)(this.diskContext(), cleanSelection(message.selection));
                this.log.info(`Freed ${Math.round(result.freed / 1024 / 1024)} MB on the disk for ${user}: ${result.deleted} files and folders deleted${result.errors.length ? `, ${result.errors.length} could not be deleted` : ''}`);
                respond({ ...result, report: await (0, disk_1.scanDisk)(this.diskContext()) });
            }
            else {
                fail(`Unknown command: ${String(message.cmd)}`);
            }
        }
        catch (error) {
            this.log.debug(`Disk: ${error instanceof Error ? error.message : String(error)}`);
            fail(error);
        }
    }
    /** Where things are on the host of this instance */
    diskContext() {
        const rootDir = (0, node_path_1.normalize)((0, node_path_1.join)(adapter_core_1.controllerDir, '..', '..'));
        let dataDir;
        try {
            dataDir = (0, node_path_1.normalize)((0, adapter_core_1.getAbsoluteDefaultDataDir)()).replace(/[/\\]$/, '');
        }
        catch {
            dataDir = (0, node_path_1.join)(rootDir, 'iobroker-data');
        }
        this.logLocation ||= (0, logSearch_1.detectLogLocation)({ controllerDir: adapter_core_1.controllerDir, dataDir });
        let user = 'iobroker';
        try {
            user = (0, node_os_1.userInfo)().username;
        }
        catch {
            // no user name on this system
        }
        return {
            host: this.host,
            platform: process.platform,
            docker: isRunningInDocker(),
            rootDir,
            dataDir,
            controllerDir: adapter_core_1.controllerDir,
            log: { directory: this.logLocation.directory, prefix: this.logLocation.prefix },
            homeDir: (0, node_os_1.homedir)(),
            user,
            tmpDir: (0, node_os_1.tmpdir)(),
            npmCache: process.env.npm_config_cache || undefined,
            uid: process.getuid?.(),
            autoremovable: (0, disk_1.askApt)(),
        };
    }
    /**
     * What can go on another host: admin cannot look at its disk, so only the commands for the shell, and the size of
     * the drive that js-controller reports there (in MB)
     *
     * @param host the name of the host
     */
    async remoteDisk(host) {
        const obj = await this.getForeignObjectAsync(`system.host.${host}`);
        if (obj?.type !== 'host') {
            throw new Error(`Unknown host ${host}`);
        }
        const [size, free] = await Promise.all([
            this.getForeignStateAsync(`system.host.${host}.diskSize`),
            this.getForeignStateAsync(`system.host.${host}.diskFree`),
        ]);
        const disk = Number(size?.val) > 0 && Number.isFinite(Number(free?.val))
            ? { size: Number(size.val) * 1024 * 1024, free: Number(free.val) * 1024 * 1024 }
            : null;
        return (0, disk_1.remoteDiskReport)((0, disk_1.remoteContext)(host, obj), disk);
    }
    /**
     * Handle `admin:mio` from the health page: the user talks with Mio.
     *
     * - `server`: start the HTTPS page for the microphone (admin runs over HTTP), answers `{port}`.
     * - `transcribe` `{audio, mime, lang}`: make text of a recording (base64), answers `{text}`.
     * - `ask` `{text, history, context, lang}`: answers `{answer, fixes, language?, clientActions?}`.
     * - `summary` `{context, lang}`: what the AI says about the state of the system, answers `{summary}` (empty when it
     *   is switched off).
     *
     * Only for a user of a GUI session: the AI answers with the rights of that user. Mio changes nothing; the
     * repairs that he proposes are done by the page, after the user allowed them.
     *
     * @param obj the message object
     */
    async processMio(obj) {
        const respond = this.buildPushResponder(obj);
        const fail = (error) => respond({ error: error instanceof Error ? error.message : String(error) });
        if (this.config.disableHealth) {
            fail(HEALTH_DISABLED);
            return;
        }
        const user = this.getUiSession(obj)?.user;
        if (!user) {
            fail('Mio talks only with the user of an admin page');
            return;
        }
        const message = (obj.message && typeof obj.message === 'object' ? obj.message : {});
        const voice = this.health?.voice || report_1.DEFAULT_VOICE;
        try {
            if (message.cmd === 'server') {
                this.voiceServer ||= new voiceServer_1.VoiceServer(this);
                respond({ port: await this.voiceServer.start(voice.port) });
            }
            else if (message.cmd === 'transcribe') {
                respond({ text: await this.mioTranscribe(voice, message) });
            }
            else if (message.cmd === 'ask') {
                const question = (0, mio_1.cleanQuestion)(obj.message);
                if (!question) {
                    fail('Empty question');
                    return;
                }
                respond({ ...(await this.mioAsk(voice, question, user)) });
            }
            else if (message.cmd === 'summary') {
                const request = (0, mio_1.cleanSummaryRequest)(obj.message);
                respond({ summary: voice.summary && request ? await this.mioSummary(voice, request) : '' });
            }
            else {
                fail(`Unknown command of Mio: ${String(message.cmd)}`);
            }
        }
        catch (error) {
            this.log.debug(`Mio: ${error instanceof Error ? error.message : String(error)}`);
            fail(error);
        }
    }
    /**
     * Make text of a recording, with the speech recognition of the settings of Mio
     *
     * @param voice the settings of Mio
     * @param message the recording
     * @param message.audio base64
     * @param message.mime the type, e.g. `audio/webm`
     * @param message.lang the language of the speech
     */
    async mioTranscribe(voice, message) {
        const audio = typeof message.audio === 'string' ? Buffer.from(message.audio, 'base64') : null;
        if (!audio?.length) {
            throw new Error('No recording');
        }
        if (audio.length > mio_1.MAX_AUDIO) {
            throw new Error('The recording is too long');
        }
        const mime = typeof message.mime === 'string' ? message.mime.slice(0, 100) : 'audio/webm';
        const lang = typeof message.lang === 'string' ? message.lang.slice(0, 10) : 'en';
        if (voice.stt.startsWith('assistant.')) {
            return (0, mio_1.transcribeWithAssistant)(this, voice.stt, audio, mime, lang);
        }
        // `ai`: the endpoint of the system settings, if it is OpenAI compatible
        const settings = await this.getChatSettings();
        const provider = settings.provider || 'openai';
        if (provider !== 'openai' && provider !== 'custom') {
            throw new Error('The speech recognition by the AI needs an OpenAI compatible provider in the system settings');
        }
        const apiKey = settings.credentialId ? await this.aiCredentials.getKey(settings.credentialId) : '';
        if (!apiKey && provider !== 'custom') {
            throw new Error('No API key configured for the selected provider');
        }
        return (0, mio_1.transcribeWithAi)({
            baseUrl: (provider === 'custom' && settings.baseUrl) || 'https://api.openai.com/v1',
            apiKey,
            model: voice.sttModel || 'whisper-1',
            audio,
            mime,
            lang,
            allowSelfSignedCerts: settings.allowSelfSignedCerts,
        });
    }
    /**
     * Ask the brain of Mio
     *
     * @param voice the settings of Mio
     * @param question what the user asks
     * @param user the user of the page: the AI of admin reads with the rights of this user
     */
    async mioAsk(voice, question, user) {
        if (voice.brain.startsWith('assistant.')) {
            return (0, mio_1.askAssistant)(this, voice.brain, question);
        }
        if (voice.brain.startsWith('pi-agent.')) {
            return (0, mio_1.askPiAgent)(this, voice.brain, question);
        }
        const { settings, provider, model, apiKey } = await this.mioAi();
        const system = (0, chatOrchestrator_1.buildSystemPromptMessage)(question.lang, 'read', { hash: '#tab-health' });
        const orchestrator = new chatOrchestrator_1.ChatOrchestrator(this.getMcpChat(user), this);
        const result = await orchestrator.run({
            provider,
            model,
            apiKey,
            baseUrl: settings.baseUrl,
            messages: [
                {
                    role: 'system',
                    content: `${system.content || ''}\n\n${(0, mio_1.mioInstructions)(question.context, question.plain, question.figure)}`,
                },
                ...question.history,
                { role: 'user', content: question.text },
            ],
            language: question.lang,
            allowSelfSignedCerts: settings.allowSelfSignedCerts,
            reasoningEffort: settings.reasoningEffort,
            maxTokens: (0, ai_core_1.resolveMaxTokens)(settings.maxTokens),
            timeoutMs: (0, ai_core_1.resolveRequestTimeout)(undefined),
            mode: 'read',
        });
        return {
            ...(0, mio_1.answerOf)(this, 'the AI', result.content, (0, mio_1.questionCheck)(question)),
            clientActions: result.clientActions,
        };
    }
    /**
     * What the AI says about the state of the system that the page shows, once for each state
     *
     * @param voice the settings of Mio
     * @param request what the page shows
     */
    mioSummary(voice, request) {
        return this.mioSummaries.get((0, mio_1.summaryKey)(voice.brain, request), async () => {
            if (voice.brain.startsWith('assistant.') || voice.brain.startsWith('pi-agent.')) {
                return (0, mio_1.summarizeWithInstance)(this, voice.brain, request);
            }
            // only what the page shows: no tools, so it is the same for every user
            const { settings, provider, model, apiKey } = await this.mioAi();
            const result = await (0, ai_core_1.chatCompletion)({
                provider,
                model,
                apiKey,
                baseUrl: settings.baseUrl,
                messages: [
                    { role: 'system', content: (0, mio_1.summaryInstructions)(request) },
                    { role: 'user', content: mio_1.SUMMARY_QUESTION },
                ],
                allowSelfSignedCerts: settings.allowSelfSignedCerts,
                reasoningEffort: settings.reasoningEffort,
                maxTokens: (0, ai_core_1.resolveMaxTokens)(settings.maxTokens),
                timeoutMs: (0, ai_core_1.resolveRequestTimeout)(undefined),
            });
            return (0, mio_1.answerOf)(this, 'the AI', result.content, (0, mio_1.summaryCheck)(request)).answer;
        });
    }
    /** The AI of the system settings, for Mio: an error tells what is missing */
    async mioAi() {
        const settings = await this.getChatSettings();
        const provider = settings.provider || 'openai';
        const model = (settings.model || '').trim();
        if (!model) {
            throw new Error('No AI is set up: choose a provider and a model in the system settings, tab AI');
        }
        const apiKey = settings.credentialId ? await this.aiCredentials.getKey(settings.credentialId) : '';
        if (!apiKey && provider !== 'custom') {
            throw new Error('No API key configured for the selected provider');
        }
        return { settings, provider, model, apiKey };
    }
    /**
     * Start Mio: the objects of `health` are created if they are missing, e.g. after an update from a file
     */
    async startHealth() {
        const ioPackage = JSON.parse((0, node_fs_1.readFileSync)(`${__dirname}/../io-package.json`).toString('utf8'));
        for (const obj of ioPackage.instanceObjects) {
            if (obj._id === monitor_1.HEALTH_CHANNEL || obj._id.startsWith(`${monitor_1.HEALTH_CHANNEL}.`)) {
                await this.setObjectNotExistsAsync(obj._id, obj);
            }
        }
        this.health = new monitor_1.HealthMonitor(this, {
            language: () => systemLanguage,
            translate: text => adapter_core_1.I18n.translate(text),
            getUsages: () => (0, stateUsages_1.collectStateUsages)(this, { lang: systemLanguage, user: 'system.user.admin' }, text => {
                const translated = adapter_core_1.I18n.getTranslatedObject(text);
                return translated[systemLanguage] || translated.en || text;
            }),
            getAdapterHealth: off => (0, adapters_1.collectAdapterHealth)(this, systemLanguage, off),
        });
        await this.health.start();
    }
    /**
     * Handle `checkDocker` of the jsonConfig control with the same name: can the instance use Docker on its host?
     *
     * See `checkDockerForInstance` - the js-controller of the host is asked, also the one of the own host, which is
     * checked here only if that one cannot.
     *
     * @param obj the message object
     */
    async processCheckDocker(obj) {
        const answer = await (0, checkDocker_1.checkDockerForInstance)(obj.message, {
            ownHost: this.host,
            checkLocal: () => this.checkLocalDocker(),
            getHost: async (host) => {
                const id = `system.host.${host}`;
                const hostObj = await this.getForeignObjectAsync(id);
                if (hostObj?.type !== 'host') {
                    return null;
                }
                const alive = await this.getForeignStateAsync(`${id}.alive`);
                return {
                    alive: !!alive?.val,
                    supportsCheckDocker: () => this.isHostFeatureSupported(hostObj, 'CONTROLLER_CHECK_DOCKER', (command, message, timeout) => this.requestHost(host, command, message, timeout ?? FEATURE_CHECK_TIMEOUT_MS)),
                };
            },
            requestHost: (host, message) => this.requestHost(host, 'checkDocker', message, DOCKER_CHECK_HOST_TIMEOUT_MS),
            log: text => this.log.debug(text),
        });
        if (answer.host !== this.host) {
            this.log.debug(`Docker on host ${answer.host}: ${JSON.stringify(answer)}`);
        }
        if (obj.callback) {
            this.sendTo(obj.from, obj.command, answer, obj.callback);
        }
    }
    /** Check Docker on the host this instance runs on */
    async checkLocalDocker() {
        const dockerManager = new plugin_docker_1.DockerManager({
            logger: {
                // 'off' is not a level of the logger: the least verbose one
                level: this.common?.loglevel === 'off' ? 'error' : this.common?.loglevel || 'info',
                silly: this.log.silly.bind(this.log),
                debug: this.log.debug.bind(this.log),
                info: this.log.info.bind(this.log),
                warn: this.log.warn.bind(this.log),
                error: this.log.error.bind(this.log),
            },
            quiet: true,
            namespace: this.namespace,
        });
        try {
            return await dockerManager.getDockerDaemonInfo();
        }
        finally {
            void dockerManager.destroy();
        }
    }
    /**
     * Send a command to a host and wait for the answer.
     *
     * A host that does not know a command never answers, hence the timeout.
     *
     * @param host name of the host without `system.host.`
     * @param command the host command
     * @param message its message
     * @param timeout how long to wait
     */
    requestHost(host, command, message, timeout) {
        return new Promise((resolve, reject) => {
            const timer = this.setTimeout(() => reject(new Error(`Host ${host} did not answer "${command}"`)), timeout);
            this.sendToHost(`system.host.${host}`, command, message, answer => {
                if (timer) {
                    this.clearTimeout(timer);
                }
                resolve(answer);
            });
        });
    }
    /** The log files of the host this instance runs on, read from the disk */
    getLocalLogFiles() {
        if (!this.logLocation) {
            let dataDir;
            try {
                dataDir = (0, adapter_core_1.getAbsoluteDefaultDataDir)();
            }
            catch {
                dataDir = undefined;
            }
            this.logLocation = (0, logSearch_1.detectLogLocation)({ controllerDir: adapter_core_1.controllerDir, dataDir });
            this.log.debug(`Log files for the search: ${this.logLocation.directory}, ${this.logLocation.prefix}.<date>${this.logLocation.extension} (${this.logLocation.source})`);
        }
        return (0, logSearch_1.createLocalLogFiles)(this.logLocation);
    }
    /**
     * Search the log files of another host.
     *
     * A js-controller that knows the host command `searchLogs` searches its files itself and sends only the
     * matching entries. An older one - and one that answers the command with an error - sends every file with
     * `getLogFile`, as for the download of a log file, and admin searches them.
     *
     * @param host name of the host without `system.host.`
     * @param filters what to look for
     */
    async searchRemoteLogFiles(host, filters) {
        const id = `system.host.${host}`;
        const obj = await this.getForeignObjectAsync(id);
        if (obj?.type !== 'host') {
            throw new Error(`Unknown host ${host}`);
        }
        const alive = await this.getForeignStateAsync(`${id}.alive`);
        if (!alive?.val) {
            throw new Error(`Host ${host} is not running`);
        }
        const request = (command, message, timeout = LOG_SEARCH_HOST_TIMEOUT_MS) => this.requestHost(host, command, message, timeout);
        if (await this.isHostFeatureSupported(obj, 'CONTROLLER_SEARCH_LOGS', request)) {
            const answer = (await request('searchLogs', filters));
            if (answer && Array.isArray(answer.lines)) {
                return answer;
            }
            // The host knows the command but cannot do it, e.g. because it writes no log file at all.
            // Its files are read the way those of an older controller are read.
            this.log.debug(`Host ${host} could not search its log files (${answer?.error || 'no answer'}), reading them instead`);
        }
        return (0, logSearch_1.searchLogFiles)({ files: (0, logSearch_1.createRemoteLogFiles)(request), ...filters });
    }
    /**
     * Ask a host whether its js-controller supports a feature.
     *
     * Only a js-controller from 7.2.0 on answers this question, so an older one is not asked at all.
     *
     * @param obj object of the host
     * @param feature name of the feature
     * @param request sends a command to the host
     */
    async isHostFeatureSupported(obj, feature, request) {
        const version = semver.coerce(obj.common.installedVersion);
        if (!version || semver.lt(version, '7.2.0')) {
            return false;
        }
        try {
            const answer = (await request('checkFeatureSupported', feature, FEATURE_CHECK_TIMEOUT_MS));
            return answer?.result === true;
        }
        catch {
            return false;
        }
    }
    getName(name) {
        if (!name) {
            return undefined;
        }
        if (typeof name === 'string') {
            return name;
        }
        if (typeof name === 'object') {
            return name[this.language || 'en'] || name.en;
        }
        return undefined;
    }
    /**
     * A GUI page registers itself for pushed answers, and gets the secret of its session back.
     *
     * The subscription is the only moment at which this adapter can see *who* is on the other end: the
     * socket layer runs in this process and hands over the id of the connection, whose ACL it has
     * already calculated. User and rights are recorded here, and the page gets a secret to name the
     * session with - a later `chat:send` carries that secret instead of claiming a user itself.
     *
     * Only our own message type is accepted - anything else is some other UI asking for something we
     * do not serve.
     *
     * @param info client id and the subscribe message, as the messaging controller hands it over
     * @param info.clientId the id to address this client with later
     * @param info.message the subscribe message, carrying the type and the socket id of the page
     */
    onUiClientSubscribe(info) {
        const message = info.message?.message;
        if (message?.type !== UI_PUSH_MESSAGE_TYPE) {
            return { accepted: false, error: `Unknown subscription type "${message?.type || ''}"` };
        }
        const acl = this.getSocketAcl(message.sid);
        const session = (0, node_crypto_1.randomBytes)(24).toString('hex');
        this.uiPushSessions.set(session, {
            clientId: info.clientId,
            user: acl?.user || '',
            // The socket layer calculated this right for `cmdExec` when the connection was opened, the
            // whitelist restrictions of the address included. Recalculating it from the groups of the
            // user here would silently widen it again.
            mayExecute: !!acl?.other?.execute,
            proposedActions: new Map(),
        });
        this.log.debug(`GUI session of "${acl?.user || 'unknown'}" subscribed for pushed answers (${this.uiPushSessions.size} open)`);
        return { accepted: true, session };
    }
    /**
     * A GUI page went away - drop every session that pointed at it.
     *
     * @param info the client the messaging controller is retiring
     * @param info.clientId the id that is going away
     */
    onUiClientUnsubscribe(info) {
        for (const [session, entry] of this.uiPushSessions) {
            if (entry.clientId === info.clientId) {
                this.uiPushSessions.delete(session);
            }
        }
        this.log.debug(`GUI session unsubscribed (${this.uiPushSessions.size} open)`);
    }
    /**
     * The ACL the socket layer calculated for one open connection of this instance's web server.
     *
     * With authentication it belongs to the logged-in user, without it to the configured default user,
     * and in both cases a whitelist of the address has already been applied to it.
     *
     * @param sid the socket id, as the `clientSubscribe` message carries it
     */
    getSocketAcl(sid) {
        if (!sid) {
            return null;
        }
        const sockets = socket?.getSocketsList();
        if (!sockets) {
            return null;
        }
        const clients = Array.isArray(sockets) ? sockets : Object.values(sockets);
        return clients.find(client => client.id === sid)?._acl || null;
    }
    /**
     * The session a request names in `uiSession`, if it is one this adapter handed out.
     *
     * @param obj the incoming sendTo message
     */
    getUiSession(obj) {
        const session = (obj.message?.uiSession || '').toString().trim();
        return session ? this.uiPushSessions.get(session) : undefined;
    }
    /**
     * Build the function that delivers the answer of one long request (`chat:*`, `admin:searchLogs`).
     *
     * If the page registered for pushed answers and named itself in the message, the answer goes out as
     * an instance message and the socket callback is acknowledged right away - the request takes longer
     * than the 30 s the callback lives. Everything else - an older frontend, a script talking to us -
     * keeps the plain request/response behaviour.
     *
     * @param obj the incoming sendTo message
     */
    buildPushResponder(obj) {
        const session = (obj.message?.uiSession || '').toString().trim();
        const requestId = (obj.message?.requestId || '').toString().trim();
        const clientId = this.getUiSession(obj)?.clientId;
        if (!clientId || !requestId) {
            return response => {
                if (obj.callback) {
                    this.sendTo(obj.from, obj.command, response, obj.callback);
                }
            };
        }
        // Release the socket callback immediately - it has 30 s to live, the request has more.
        this.sendTo(obj.from, obj.command, { accepted: true, requestId }, obj.callback);
        let sent = false;
        return response => {
            if (sent) {
                return;
            }
            sent = true;
            (0, uiPush_1.pushToUI)(this, { clientId, data: { type: UI_PUSH_MESSAGE_TYPE, requestId, ...response } }, e => {
                // The tab was closed, or the subscription was dropped in the meantime.
                this.uiPushSessions.delete(session);
                this.log.warn(`Cannot deliver the answer of "${obj.command}" to the GUI: ${e instanceof Error ? e.message : String(e)}`);
            });
        };
    }
    /**
     * The system-wide assistant configuration from `system.ai`, as the settings dialog saved it.
     *
     * This is the only source for the endpoint, the model and the credential of a chat request. The
     * dialog writes the object, which needs object-write rights - so configuring the assistant is a
     * separate permission from using it.
     */
    async getChatSettings() {
        try {
            const config = await this.getForeignObjectAsync(ai_core_1.SYSTEM_AI_OBJECT_ID);
            const native = config?.native;
            if (native && typeof native === 'object') {
                return native;
            }
        }
        catch {
            // no object yet, or no permission to read it - the caller reports the missing model
        }
        return {};
    }
    /**
     * Handle `chat:*` messages from the admin GUI chat helper.
     *
     * - `chat:getProviders` — list the AI credentials the user can pick (id + name, no secrets).
     * - `chat:testConnection` — validate a provider/key by listing its models.
     * - `chat:send` — run one chat turn: the backend drives the LLM ↔ MCP tool loop and returns the
     *   final answer, the new messages and the executed tool steps.
     * - `chat:getTools` / `chat:callTool` — low-level access to the in-process MCP tool layer (A1).
     *
     * A message box message carries neither a socket id nor a user: whoever may call `sendTo` at all
     * can send any of these commands, and nothing in the message can be trusted to say on whose behalf
     * it comes. Every command that reaches the tools therefore requires `uiSession` - the secret of a
     * GUI session this adapter handed out when the page subscribed (see `onUiClientSubscribe`) - and
     * runs with the user and the rights recorded for that session.
     *
     * @param obj the message object
     */
    async processChatMessage(obj) {
        // Answers go through this from here on: either straight back through the socket callback, or -
        // for a panel that registered for it - pushed as an instance message. See `buildPushResponder`.
        const respond = this.buildPushResponder(obj);
        const fail = (error) => respond({
            error: error instanceof Error ? error.message : typeof error === 'string' ? error : JSON.stringify(error),
        });
        const session = this.getUiSession(obj);
        // Everything below this line talks to the tools or to an AI endpoint. Without a session there
        // is nobody to attribute it to, so there is nothing to authorize it with either.
        if (CHAT_COMMANDS_NEEDING_SESSION.includes(obj.command) && !session?.user) {
            fail(session
                ? 'The assistant can only be used from an admin GUI session of a known user'
                : 'The assistant can only be used from a subscribed admin GUI session');
            return;
        }
        const user = (session?.user || '');
        if (obj.command === 'chat:getTools') {
            try {
                const tools = await this.getMcpChat(user).getTools();
                respond({ tools });
            }
            catch (e) {
                fail(e);
            }
            return;
        }
        if (obj.command === 'chat:callTool') {
            const message = (obj.message || {});
            if (!message.name) {
                fail('Tool name is required');
                return;
            }
            // A single tool call without the loop around it has no confirmation step, so it stays with
            // the users who may run commands anyway. The tools themselves run under their ACLs.
            if (!session?.mayExecute) {
                fail(CHAT_NO_EXECUTE_RIGHTS);
                return;
            }
            try {
                const result = await this.getMcpChat(user).callTool(message.name, message.args);
                respond({ ...result });
            }
            catch (e) {
                fail(e);
            }
            return;
        }
        if (obj.command === 'chat:getProviders') {
            // List the configured AI credentials (id + name, no secrets) the user can pick from.
            try {
                const credentials = await this.getObjectViewAsync('system', 'config', {
                    startkey: 'system.credentials.',
                    endkey: 'system.credentials.\u9999',
                });
                const providers = [];
                credentials.rows.forEach(row => {
                    if (row.value.native.type === 'ai') {
                        providers.push({
                            name: this.getName(row.value.common.name),
                            id: row.value._id,
                            icon: row.value.common.icon,
                        });
                    }
                });
                respond({ providers });
            }
            catch (e) {
                fail(e);
            }
            return;
        }
        if (obj.command === 'chat:testConnection') {
            const message = (obj.message || {});
            // This one takes the endpoint and the key straight from the settings form, because that is
            // the point of it: trying them before they are saved. It therefore makes this instance
            // fetch a URL of the caller's choosing and stays with the users who may configure the
            // assistant - which is the same right that lets them run a command directly.
            if (!session?.mayExecute) {
                fail(CHAT_NO_EXECUTE_RIGHTS);
                return;
            }
            try {
                const provider = message.provider || 'openai';
                // Prefer an explicit key from the settings form; otherwise resolve from the store.
                let apiKey = (message.apiKey || '').trim();
                if (!apiKey && message.credentialId) {
                    apiKey = await this.aiCredentials.getKey(message.credentialId);
                }
                const models = await (0, ai_core_1.listModels)({
                    provider,
                    apiKey,
                    baseUrl: message.baseUrl,
                    allowSelfSignedCerts: message.allowSelfSignedCerts,
                });
                respond({ success: true, models, count: models.length });
            }
            catch (e) {
                fail(e);
            }
            return;
        }
        if (obj.command === 'chat:getMcpInfo') {
            // Everything the "use the assistant without an API" help dialog needs: the exact system
            // prompts the assistant runs with, and the HTTP endpoint(s) that expose the MCP server so the
            // user can wire an external AI client (Claude/Codex/Gemini/…) straight to ioBroker.
            //
            // It names every address at which this system offers its tooling, and it exists to set up a
            // client against it - the same purpose, and the same right, as the connection test.
            if (!session?.mayExecute) {
                fail(CHAT_NO_EXECUTE_RIGHTS);
                return;
            }
            try {
                // For external clients: without the admin-local tools, which `/mcp` does not offer
                const promptRead = (0, chatOrchestrator_1.buildSystemPromptMessage)(systemLanguage, 'read', undefined, { external: true }).content || '';
                const promptAct = (0, chatOrchestrator_1.buildSystemPromptMessage)(systemLanguage, 'act', undefined, { external: true }).content || '';
                // Does THIS admin still embed the MCP server on its own web server? (off => no `/mcp` here)
                const adminMcpEnabled = !this.config.disableMcp;
                // Collect every web server and every mcp adapter instance so we can resolve WHERE each mcp
                // instance is actually reachable: a web extension is reachable ONLY through its host web
                // instance's port; standalone it is reachable ONLY on its own port (never both).
                const instances = await this.getObjectViewAsync('system', 'instance', {
                    startkey: 'system.adapter.',
                    endkey: 'system.adapter.香',
                });
                const webInstances = {};
                const mcpInstances = [];
                instances.rows.forEach(row => {
                    const id = row.value?._id?.substring('system.adapter.'.length);
                    if (!id) {
                        return;
                    }
                    const adapterName = id.replace(/\.\d+$/, '');
                    const native = (row.value?.native || {});
                    const enabled = !!row.value?.common?.enabled;
                    if (adapterName === 'web' && native.port) {
                        webInstances[id] = { port: Number(native.port), secure: !!native.secure, enabled };
                    }
                    else if (adapterName === 'mcp') {
                        mcpInstances.push({
                            id,
                            // ioBroker web-extension convention: '' = standalone, '*' = all web servers, else a web id.
                            webInstance: (native.webInstance ?? '').toString(),
                            port: native.port ? Number(native.port) : undefined,
                            secure: !!native.secure,
                            enabled,
                        });
                    }
                });
                const endpoints = [];
                const seen = new Set();
                const add = (ep) => {
                    const key = `${ep.secure ? 's' : ''}:${ep.port}`;
                    if (!seen.has(key)) {
                        seen.add(key);
                        endpoints.push(ep);
                    }
                };
                // 1) The MCP server embedded in this admin's own web server (only when enabled here).
                if (adminMcpEnabled && this.config.port) {
                    add({ id: this.namespace, port: this.config.port, secure: !!this.config.secure, kind: 'admin' });
                }
                // 2) Each RUNNING mcp adapter instance, resolved to where it actually listens.
                mcpInstances.forEach(inst => {
                    if (!inst.enabled) {
                        return; // a stopped instance exposes nothing
                    }
                    if (!inst.webInstance) {
                        // standalone — its own port only
                        if (inst.port) {
                            add({ id: inst.id, port: inst.port, secure: inst.secure, kind: 'mcp' });
                        }
                    }
                    else if (inst.webInstance === '*') {
                        // web extension on every running web instance
                        Object.entries(webInstances).forEach(([webId, w]) => {
                            if (w.enabled) {
                                add({ id: webId, port: w.port, secure: w.secure, kind: 'web' });
                            }
                        });
                    }
                    else {
                        // web extension on one specific web instance
                        const w = webInstances[inst.webInstance];
                        if (w?.enabled) {
                            add({ id: inst.webInstance, port: w.port, secure: w.secure, kind: 'web' });
                        }
                    }
                });
                // Whether the iobroker.mcp adapter is installed at all (so the dialog can hint to install it).
                let mcpInstalled = mcpInstances.length > 0;
                if (!mcpInstalled) {
                    try {
                        mcpInstalled = !!(await this.getForeignObjectAsync('system.adapter.mcp'));
                    }
                    catch {
                        // ignore — the object may not exist
                    }
                }
                respond({ promptRead, promptAct, endpoints, mcpInstalled, adminMcpEnabled });
            }
            catch (e) {
                fail(e);
            }
            return;
        }
        if (obj.command === 'chat:send') {
            /*
             * Only the conversation and what the user decided come from the message. Which endpoint is
             * asked, with which key, is read from `system.ai` below: a caller who could name the
             * endpoint could make this instance post the conversation - and the credentials it resolves
             * - to a host of their choosing, and point a stored key at it.
             */
            const message = (obj.message || {});
            try {
                if (!Array.isArray(message.messages) || !message.messages.length) {
                    fail('messages are required');
                    return;
                }
                // Acting needs the right that a command on the host needs, because that is what the
                // action tools amount to. Reading stays open to everyone who may use the assistant.
                if (message.mode === 'act' && !session?.mayExecute) {
                    fail(CHAT_NO_EXECUTE_RIGHTS);
                    return;
                }
                const settings = await this.getChatSettings();
                const provider = settings.provider || 'openai';
                const model = (settings.model || '').trim();
                if (!model) {
                    fail('No model configured for the assistant');
                    return;
                }
                const apiKey = settings.credentialId ? await this.aiCredentials.getKey(settings.credentialId) : '';
                // Only the custom (OpenAI-compatible, e.g. local Ollama) provider may run without a key.
                // A base URL is custom-only, so a stale one must not let a keyless OpenAI request through.
                if (!apiKey && provider !== 'custom') {
                    fail('No API key configured for the selected provider');
                    return;
                }
                /*
                 * A decision only counts for an action this adapter itself proposed in the previous turn
                 * of this session, and the tool call that comes back with the conversation has to be the
                 * one it proposed. The caller writes the conversation it sends, so without this it could
                 * put an action into it and approve it in the same message - the confirmation would be
                 * nothing but a field the caller fills in.
                 */
                const proposedActions = session?.proposedActions || new Map();
                const approvals = {};
                for (const [id, approved] of Object.entries(message.approvals || {})) {
                    if (proposedActions.has(id)) {
                        approvals[id] = !!approved;
                    }
                }
                const orchestrator = new chatOrchestrator_1.ChatOrchestrator(this.getMcpChat(user), this);
                const result = await orchestrator.run({
                    provider,
                    model,
                    apiKey,
                    baseUrl: settings.baseUrl,
                    messages: message.messages,
                    language: systemLanguage,
                    allowSelfSignedCerts: settings.allowSelfSignedCerts,
                    reasoningEffort: settings.reasoningEffort,
                    maxToolRounds: message.maxToolRounds,
                    mode: message.mode,
                    approvals,
                    autoApprove: message.autoApprove,
                    uiContext: message.uiContext,
                    maxTokens: (0, ai_core_1.resolveMaxTokens)(settings.maxTokens),
                    timeoutMs: (0, ai_core_1.resolveRequestTimeout)(message.timeout),
                    proposedActions,
                });
                if (session) {
                    // What is open now replaces what was open before: an id of a finished turn must not
                    // stay approvable, and one of an aborted turn must not come back later.
                    session.proposedActions = new Map((result.openToolCalls || []).map(action => [
                        action.id,
                        { tool: action.tool, args: action.args },
                    ]));
                }
                respond({ success: true, ...result });
            }
            catch (e) {
                fail(e);
            }
            return;
        }
        fail(`Unknown chat command: ${obj.command}`);
    }
    processNotificationsGui(obj) {
        if (obj.command === 'admin:getNotificationSchema') {
            const guiMessage = obj.message;
            const alreadyDone = this.changedPasswords.find(item => item.login === guiMessage.login && item.password === guiMessage.password);
            let schema;
            if (alreadyDone?.result === true) {
                schema = {
                    type: 'panel',
                    items: {
                        _info: {
                            type: 'staticText',
                            text: adapter_core_1.I18n.getTranslatedObject('The password for user "%s" was successfully changed', guiMessage.login),
                            style: { color: 'green' },
                            sm: 12,
                        },
                    },
                };
            }
            else if (alreadyDone?.result === false) {
                schema = {
                    type: 'panel',
                    items: {
                        _info: {
                            type: 'staticText',
                            text: adapter_core_1.I18n.getTranslatedObject('Cannot change password for %s:', guiMessage.login),
                            style: { color: 'orange' },
                            sm: 12,
                        },
                        _info1: {
                            newLine: true,
                            type: 'staticText',
                            text: `sudo passwd ${guiMessage.login}`,
                            style: { fontFamilies: 'monospace', color: 'green', backgroundColor: 'black' },
                            sm: 12,
                        },
                        _info3: {
                            newLine: true,
                            type: 'staticText',
                            text: adapter_core_1.I18n.getTranslatedObject('Enter your new password by prompt.'),
                            style: { fontFamilies: 'monospace', color: 'green', backgroundColor: 'black' },
                            sm: 12,
                        },
                    },
                };
            }
            else if (alreadyDone) {
                // Ask user for new password and for password repeat
                schema = {
                    type: 'panel',
                    items: {
                        _info: {
                            type: 'header',
                            size: 5,
                            text: adapter_core_1.I18n.getTranslatedObject(`User "%s" has well known password. We suggest to change it.`, guiMessage.login),
                            style: { color: 'orange' },
                            sm: 12,
                        },
                        password: {
                            newLine: true,
                            label: adapter_core_1.I18n.getTranslatedObject('New password'),
                            type: 'password',
                            help: adapter_core_1.I18n.getTranslatedObject('Minimal length is 6 chars'),
                            visible: true,
                            sm: 12,
                            md: 6,
                        },
                        passwordRepeat: {
                            label: adapter_core_1.I18n.getTranslatedObject('Password repeat'),
                            type: 'password',
                            visible: true,
                            sm: 12,
                            md: 6,
                        },
                        _send: {
                            newLine: true,
                            type: 'sendto',
                            command: 'admin:setPassword',
                            jsonData: `{ "oldPassword": "${guiMessage.password}", "login": "${guiMessage.login}", "password": "$\{data.password}", "passwordRepeat": "$\{data.passwordRepeat}" }`,
                            label: adapter_core_1.I18n.getTranslatedObject('Set password'),
                            disabled: '!data.password || !data.passwordRepeat || data.password.length < 6 || data.password !== data.passwordRepeat',
                            sm: 6,
                            md: 3,
                            variant: 'contained',
                        },
                    },
                };
            }
            else {
                schema = {
                    type: 'panel',
                    items: {
                        _info: {
                            type: 'staticText',
                            text: adapter_core_1.I18n.getTranslatedObject('This message is no more actual and was generated by other instance start'),
                            style: { color: 'grey' },
                            sm: 12,
                        },
                    },
                };
            }
            this.sendTo(obj.from, obj.command, { schema }, obj.callback);
        }
        else if (obj.command === 'admin:setPassword') {
            // compare password and passwordRepeat
            const guiMessage = obj.message;
            // empty password isn't allowed
            if (!guiMessage.password) {
                this.sendTo(obj.from, obj.command, {
                    command: {
                        command: 'message',
                        message: adapter_core_1.I18n.getTranslatedObject("Empty password isn't allowed"),
                        refresh: true,
                    },
                }, obj.callback);
            }
            else if (guiMessage.password !== guiMessage.passwordRepeat) {
                this.sendTo(obj.from, obj.command, {
                    command: {
                        command: 'message',
                        message: adapter_core_1.I18n.getTranslatedObject('Password and password repeat are not equal'),
                        refresh: true,
                    },
                }, obj.callback);
            }
            else if (guiMessage.password.length < 6) {
                this.sendTo(obj.from, obj.command, {
                    command: {
                        command: 'message',
                        message: adapter_core_1.I18n.getTranslatedObject('Password is too short (min 6 chars)'),
                        refresh: true,
                    },
                }, obj.callback);
            }
            else {
                void (0, checkLinuxPass_1.setLinuxPassword)(guiMessage.login, guiMessage.oldPassword, guiMessage.password).then(result => {
                    this.changedPasswords = this.changedPasswords.filter(item => item.password !== guiMessage.login && item.login !== guiMessage.oldPassword);
                    this.changedPasswords.push({
                        login: guiMessage.login,
                        password: guiMessage.oldPassword,
                        result: result === true,
                    });
                    if (result === true) {
                        this.sendTo(obj.from, obj.command, {
                            command: {
                                command: 'message',
                                message: adapter_core_1.I18n.getTranslatedObject('Password successfully changed for "%s"', guiMessage.login),
                                refresh: true,
                            },
                        }, obj.callback);
                    }
                    else {
                        this.sendTo(obj.from, obj.command, {
                            command: {
                                command: 'message',
                                message: adapter_core_1.I18n.getTranslatedObject(`Cannot change password for "%s": %s`, guiMessage.login, result),
                                style: { color: 'red' },
                                refresh: true,
                            },
                        }, obj.callback);
                    }
                });
            }
        }
    }
    /**
     * Is called when the adapter shuts down - callback has to be called under any circumstances!
     *
     * @param callback Callback after unloading
     */
    onUnload = (callback) => {
        if (this.timerRepo) {
            this.clearTimeout(this.timerRepo);
            this.timerRepo = undefined;
        }
        if (this.timerNews) {
            this.clearTimeout(this.timerNews);
            this.timerNews = undefined;
        }
        if (this.ratingTimeout) {
            this.clearTimeout(this.ratingTimeout);
            this.ratingTimeout = undefined;
        }
        if (this.updaterTimeout) {
            this.clearTimeout(this.updaterTimeout);
            this.updaterTimeout = undefined;
        }
        for (const manager of this.mcpChats.values()) {
            void manager.close();
        }
        this.mcpChats.clear();
        this.health?.stop();
        this.voiceServer?.stop();
        try {
            this.log.info(`terminating http${this.config.secure ? 's' : ''} server on port ${this.config.port}`);
            socket?.close();
            webServer.close();
            callback();
        }
        catch {
            callback();
        }
    };
    onLog = (obj) => socket?.sendLog(obj);
    async createUpdateInfo() {
        const promises = [];
        // create a connected object and state
        const updatesNumberObj = objects[`${this.namespace}.info.updatesNumber`];
        if (!updatesNumberObj || !updatesNumberObj.common || updatesNumberObj.common.type !== 'number') {
            const obj = {
                _id: 'info.updatesNumber',
                type: 'state',
                common: {
                    role: 'state',
                    name: {
                        en: 'Number of adapters to update',
                        de: 'Anzahl der zu aktualisierenden Adapter',
                        ru: 'Количество адаптеров для обновления',
                        pt: 'Número de adaptadores para atualizar',
                        nl: 'Aantal adapters om te updaten',
                        fr: "Nombre d'adaptateurs à mettre à jour",
                        it: 'Numero di adattatori da aggiornare',
                        es: 'Número de adaptadores para actualizar',
                        pl: 'Liczba adapterów do aktualizacji',
                        uk: 'Кількість адаптерів для оновлення',
                        'zh-cn': '要更新的适配器数量',
                    },
                    type: 'number',
                    read: true,
                    write: false,
                    def: 0,
                },
                native: {},
            };
            await this.setObject(obj._id, obj);
        }
        const updatesListObj = objects[`${this.namespace}.info.updatesList`];
        if (!updatesListObj || !updatesListObj.common || updatesListObj.common.type !== 'string') {
            const obj = {
                _id: 'info.updatesList',
                type: 'state',
                common: {
                    role: 'indicator.updates',
                    name: {
                        en: 'List of adapters to update',
                        de: 'Liste der zu aktualisierenden Adapter',
                        ru: 'Список адаптеров для обновления',
                        pt: 'Lista de adaptadores para atualizar',
                        nl: 'Lijst met adapters die moeten worden bijgewerkt',
                        fr: 'Liste des adaptateurs à mettre à jour',
                        it: 'Elenco degli adattatori da aggiornare',
                        es: 'Lista de adaptadores para actualizar',
                        pl: 'Lista adapterów do aktualizacji',
                        uk: 'Список адаптерів для оновлення',
                        'zh-cn': '要更新的适配器列表',
                    },
                    type: 'string',
                    read: true,
                    write: false,
                    def: '',
                },
                native: {},
            };
            await this.setObject(obj._id, obj);
        }
        const newUpdatesObj = objects[`${this.namespace}.info.newUpdates`];
        if (!newUpdatesObj || !newUpdatesObj.common || newUpdatesObj.common.type !== 'boolean') {
            const obj = {
                _id: 'info.newUpdates',
                type: 'state',
                common: {
                    role: 'indicator.updates',
                    name: {
                        en: 'Indicator if new adapter updates are available',
                        de: 'Anzeige, ob neue Adapter-Updates verfügbar sind',
                        ru: 'Индикатор наличия новых обновлений адаптера',
                        pt: 'Indicador se novas atualizações do adaptador estão disponíveis',
                        nl: 'Indicator of er nieuwe adapter-updates beschikbaar zijn',
                        fr: "Indicateur si de nouvelles mises à jour de l'adaptateur sont disponibles",
                        it: "Indicatore se sono disponibili nuovi aggiornamenti dell'adattatore",
                        es: 'Indicador si hay nuevas actualizaciones de adaptadores disponibles',
                        pl: 'Wskaźnik, czy dostępne są nowe aktualizacje adaptera',
                        uk: 'Індикатор наявності нових оновлень адаптера',
                        'zh-cn': '指示是否有新的适配器更新可用',
                    },
                    type: 'boolean',
                    read: true,
                    write: false,
                    def: false,
                },
                native: {},
            };
            promises.push(this.setObjectAsync(obj._id, obj));
        }
        const updatesJsonObj = objects[`${this.namespace}.info.updatesJson`];
        if (!updatesJsonObj || !updatesJsonObj.common || updatesJsonObj.common.type !== 'string') {
            const obj = {
                _id: 'info.updatesJson',
                type: 'state',
                common: {
                    role: 'indicator.updates',
                    name: {
                        en: 'JSON string with adapter update information',
                        de: 'JSON-String mit Adapteraktualisierungsinformationen',
                        ru: 'Строка JSON с информацией об обновлении адаптера',
                        pt: 'String JSON com informações de atualização do adaptador',
                        nl: 'JSON-tekenreeks met adapter-update-informatie',
                        fr: "Chaîne JSON avec les informations de mise à jour de l'adaptateur",
                        it: "Stringa JSON con informazioni sull'aggiornamento dell'adattatore",
                        es: 'Cadena JSON con información de actualización del adaptador',
                        pl: 'Ciąg JSON z informacjami o aktualizacji adaptera',
                        uk: 'Рядок JSON з інформацією про оновлення адаптера',
                        'zh-cn': '带有适配器更新信息的 JSON 字符串',
                    },
                    type: 'string',
                    read: true,
                    write: false,
                    def: '{}',
                },
                native: {},
            };
            promises.push(this.setObjectAsync(obj._id, obj));
        }
        const lastUpdateCheckObj = objects[`${this.namespace}.info.lastUpdateCheck`];
        if (!lastUpdateCheckObj || !lastUpdateCheckObj.common || lastUpdateCheckObj.common.type !== 'number') {
            const obj = {
                _id: 'info.lastUpdateCheck',
                type: 'state',
                common: {
                    role: 'value.time',
                    name: {
                        en: 'Timestamp of last update check',
                        de: 'Zeitstempel der letzten UpdatePrüfung',
                        ru: 'Отметка времени последней проверки обнвлений',
                        pt: 'Timestamp da última verificação de atualizaçã',
                        nl: 'Tijdstempel van laatste updatecontrole',
                        fr: 'Horodatage de la dernière vérificationde mise à jour',
                        it: "Timestamp dell'ultimo controllo di aggiornamento",
                        es: 'Marca de tiempo de la última verificación de actalización',
                        pl: 'Znacznik czasu ostatniego sprawdzenia aktualizacji',
                        uk: 'Відмітка часу останньої перевірки оновлень',
                        'zh-cn': '上次更新检查的时间戳',
                    },
                    type: 'number',
                    read: true,
                    write: false,
                    def: 0,
                },
                native: {},
            };
            promises.push(this.setObjectAsync(obj._id, obj));
        }
        if (!objects[`${this.namespace}.info.nodeRecommendedNotified`]) {
            const obj = {
                _id: 'info.nodeRecommendedNotified',
                type: 'state',
                common: {
                    role: 'json',
                    name: {
                        en: 'Last reminder about a not recommended Node.js version per host',
                        de: 'Letzte Erinnerung an eine nicht empfohlene Node.js-Version je Host',
                        ru: 'Последнее напоминание о нерекомендуемой версии Node.js для каждого хоста',
                        pt: 'Último lembrete sobre uma versão do Node.js não recomendada por host',
                        nl: 'Laatste herinnering over een niet aanbevolen Node.js-versie per host',
                        fr: 'Dernier rappel concernant une version de Node.js non recommandée par hôte',
                        it: 'Ultimo promemoria su una versione di Node.js non consigliata per host',
                        es: 'Último recordatorio sobre una versión de Node.js no recomendada por host',
                        pl: 'Ostatnie przypomnienie o niezalecanej wersji Node.js dla każdego hosta',
                        uk: 'Останнє нагадування про нерекомендовану версію Node.js для кожного хоста',
                        'zh-cn': '每个主机关于不推荐的 Node.js 版本的最后提醒',
                    },
                    type: 'object',
                    read: true,
                    write: false,
                    def: '{}',
                },
                native: {},
            };
            promises.push(this.setObjectAsync(obj._id, obj));
        }
        await Promise.all(promises);
    }
    /**
     * Reminds (log and notification) if the Node.js major of a host is lower than the one the active
     * repository recommends. Not more often than once in `NODE_RECOMMENDED_REMINDER_MS` per host.
     *
     * @param repoInfo `_repoInfo` of the active repository
     */
    async checkRecommendedNodeVersion(repoInfo) {
        const recommended = parseInt(repoInfo?.recommendedVersions?.nodeJsRecommended ?? repoInfo?.nodeJsRecommended, 10);
        if (!recommended) {
            return;
        }
        // only one admin instance reminds: the lowest enabled one
        const adminInstances = Object.keys(objects)
            .filter(id => id.startsWith('system.adapter.admin.') &&
            objects[id]?.type === 'instance' &&
            objects[id].common?.enabled)
            .map(id => parseInt(id.split('.').pop() || '', 10));
        if (adminInstances.length && this.instance !== Math.min(...adminInstances)) {
            return;
        }
        let notified = {};
        const state = await this.getStateAsync('info.nodeRecommendedNotified');
        if (typeof state?.val === 'string') {
            try {
                notified = JSON.parse(state.val) || {};
            }
            catch {
                // ignore
            }
        }
        let changed = false;
        const hosts = Object.keys(objects).filter(id => objects[id]?.type === 'host');
        for (const hostId of hosts) {
            const host = hostId.replace(/^system\.host\./, '');
            let version;
            if (host === this.host) {
                version = process.version;
            }
            else {
                // a host that is switched off or gone would be reminded every week
                const alive = await this.getForeignStateAsync(`${hostId}.alive`);
                if (!alive?.val) {
                    continue;
                }
                const nodeCurrent = await this.getForeignStateAsync(`${hostId}.versions.nodeCurrent`);
                version =
                    nodeCurrent?.val ||
                        objects[hostId].native?.process
                            ?.versions?.node;
            }
            const current = parseInt((version || '').replace(/^v/, ''), 10);
            if (!current || current >= recommended) {
                continue;
            }
            if (notified[host] && Date.now() - notified[host] < NODE_RECOMMENDED_REMINDER_MS) {
                continue;
            }
            // Docker can only be detected for the own host
            const text = (0, translations_1.getNodeNotRecommendedText)({
                lang: systemLanguage,
                host,
                current,
                recommended,
                docker: host === this.host && isRunningInDocker(),
                windows: host === this.host
                    ? process.platform === 'win32'
                    : objects[hostId].native?.os?.platform ===
                        'win32',
            });
            this.log.warn(text);
            await this.registerNotification('admin', 'nodeJsNotRecommended', text);
            notified[host] = Date.now();
            changed = true;
        }
        if (changed) {
            await this.setState('info.nodeRecommendedNotified', JSON.stringify(notified), true);
        }
    }
    upToDate(v1, v2) {
        return semver.gt(v2, v1);
    }
    /**
     * The content of a repository: js-controller 8 keeps it in a file, js-controller 7 in the entry itself
     *
     * @param entry the entry of the repository in `system.repositories`
     * @returns the content, or null if the host did not read the repository yet or its file cannot be read
     */
    async getRepositoryContent(entry) {
        try {
            return (await (0, repositories_1.readRepositoryContent)((id, name) => this.readFileAsync(id, name), entry));
        }
        catch (e) {
            this.log.warn(`Cannot read the content of a repository: ${e.message}`);
            return null;
        }
    }
    /**
     * Write the update information to the states
     */
    async writeUpdateInfo(
    /** current sources, if given */
    sources) {
        if (!objects['system.config'] || !objects['system.config'].common) {
            return this.log.warn('Repository cannot be read. Invalid "system.config" object.');
        }
        const activeRepo = objects['system.config']
            .common?.activeRepo;
        const systemRepos = objects['system.repositories'];
        if (!sources) {
            sources = {};
            // If a multi-repo case. Actual case
            if (Array.isArray(activeRepo)) {
                if (systemRepos?.native?.repositories) {
                    for (const repo of activeRepo) {
                        const content = await this.getRepositoryContent(systemRepos.native.repositories[repo]);
                        if (content) {
                            Object.assign(sources, content);
                        }
                        else {
                            await this.setState('info.updatesNumber', 0, true);
                            await this.setState('info.updatesList', '', true);
                            await this.setState('info.newUpdates', false, true);
                            await this.setState('info.updatesJson', '{}', true);
                            await this.setState('info.lastUpdateCheck', Date.now(), true);
                            if (systemRepos.native.repositories[repo]) {
                                this.log.warn(`Repository cannot be read: Active repo - ${repo}`);
                            }
                            else {
                                this.log.warn('No repository source configured');
                            }
                        }
                    }
                }
            }
            else if (activeRepo && systemRepos?.native?.repositories?.[activeRepo]) {
                // This is deprecated and must be deleted after a couple of years: BF 2025.02.07
                sources = (await this.getRepositoryContent(systemRepos.native.repositories[activeRepo])) || {};
            }
        }
        if (!Object.keys(sources).length) {
            await this.setState('info.updatesNumber', 0, true);
            await this.setState('info.updatesList', '', true);
            await this.setState('info.newUpdates', false, true);
            await this.setState('info.updatesJson', '{}', true);
            await this.setState('info.lastUpdateCheck', Date.now(), true);
            if (Array.isArray(activeRepo)) {
                let found = false;
                if (systemRepos?.native?.repositories) {
                    activeRepo.forEach(repo => {
                        if (systemRepos.native.repositories[repo]) {
                            this.log.warn(`Active repository "${repo}" cannot be read`);
                            found = true;
                        }
                    });
                }
                if (!found) {
                    this.log.warn(`No repository source configured. Possible values: ${systemRepos?.native?.repositories
                        ? Object.keys(systemRepos.native.repositories).join(', ')
                        : 'none'}. Active repo(s): "${activeRepo.join('", "')}"`);
                }
            }
            else if (activeRepo && systemRepos?.native?.repositories?.[activeRepo]) {
                this.log.warn(`Repository cannot be read. Active repo: ${JSON.stringify(activeRepo)}`);
            }
            else {
                this.log.warn(`No repository source configured. Possible values: ${systemRepos?.native?.repositories
                    ? Object.keys(systemRepos.native.repositories).join(', ')
                    : 'none'}. Active repo: ${JSON.stringify(activeRepo)}`);
            }
            return;
        }
        await this.checkRecommendedNodeVersion(sources._repoInfo).catch(e => this.log.warn(`Cannot check the recommended node.js version: ${e}`));
        const installed = getInstalledInfo();
        const list = [];
        const updatesJson = {};
        let newUpdateIndicator = false;
        const state = await this.getStateAsync('info.updatesJson');
        let oldUpdates;
        if (typeof state?.val === 'string') {
            try {
                oldUpdates = JSON.parse(state.val) || {};
            }
            catch (e) {
                oldUpdates = {};
                this.log.warn(`Cannot parse info.updatesJson: ${e.toString()}`);
            }
        }
        else {
            oldUpdates = {};
        }
        Object.keys(sources).forEach(name => {
            try {
                if (installed[name]?.version && sources[name].version) {
                    if (sources[name].version !== installed[name].version &&
                        !this.upToDate(sources[name].version, installed[name].version)) {
                        // Check if updates are new or already known to user
                        if (!oldUpdates ||
                            !oldUpdates[name] ||
                            oldUpdates[name].availableVersion !== sources[name].version) {
                            newUpdateIndicator = true;
                        } // endIf
                        updatesJson[name] = {
                            availableVersion: sources[name].version,
                            installedVersion: installed[name].version,
                        };
                        // remove the first part of the name
                        const n = name.indexOf('.');
                        list.push(n === -1 ? name : name.substring(n + 1));
                    }
                }
            }
            catch (err) {
                this.log.warn(`Error on version check for ${name}: ${err.toString()}`);
            }
        });
        await this.setState('info.updatesNumber', list.length, true);
        await this.setState('info.updatesList', list.join(', '), true);
        await this.setState('info.newUpdates', newUpdateIndicator, true);
        await this.setState('info.updatesJson', JSON.stringify(updatesJson), true);
        await this.setState('info.lastUpdateCheck', Date.now(), true);
        if (!newUpdateIndicator) {
            return;
        }
        const textArr = [];
        for (const [adapter, updateInfo] of Object.entries(updatesJson)) {
            const text = (0, translations_1.getAdapterUpdateText)({
                adapter,
                installedVersion: updateInfo.installedVersion,
                newVersion: updateInfo.availableVersion,
                lang: systemLanguage,
            });
            textArr.push(text);
        }
        await this.registerNotification('admin', 'adapterUpdates', textArr.join('\n'));
    }
    initSocket(server, store) {
        socket = new socket_classes_1.SocketAdmin((0, socketSettings_1.getSocketSettings)(this.config, this.secret), this, objects);
        // The session store only exists if authentication is enabled - the socket does not read it otherwise.
        // socket-classes declares its own, narrower `Store` shape, so the express-session store needs a cast.
        socket.start(server, ws_server_1.SocketIO, {
            store: store,
            oauth2Only: true,
            noBasicAuth: this.config.noBasicAuth,
        });
        // subscribe to all object changes
        socket.subscribe('objectChange', '*');
        this.getForeignObjectAsync('system.meta.uuid')
            .then(async (obj) => {
            if (obj?.native) {
                try {
                    await socket.updateRatings();
                }
                catch (error) {
                    this.log.error(`Cannot fetch ratings: ${error.toString()}`);
                }
            }
        })
            .catch(error => this.log.error(`Cannot read UUID: ${error}`));
    }
    async applyRightsToObjects(pattern, types) {
        let len = 0;
        if (typeof types === 'object') {
            for (const type of types) {
                len += await this.applyRightsToObjects(pattern, type);
            }
        }
        else {
            try {
                const doc = await this.getObjectViewAsync('system', types, {
                    startkey: `${pattern}.`,
                    endkey: `${pattern}.\u9999`,
                });
                this._tasks = this._tasks || [];
                for (const row of doc.rows) {
                    const obj = row.value;
                    // objects without an ACL are left alone - the objects DB owns that structure
                    if (obj.acl && obj.acl.owner !== this.config.defaultUser) {
                        obj.acl.owner = this.config.defaultUser;
                        await this.setForeignObjectAsync(obj._id, obj);
                        len++;
                    }
                }
            }
            catch (e) {
                this.log.error(`Error applying rights to objects: ${e.message}`);
            }
        }
        return len;
    }
    async applyRights() {
        this.config.accessAllowedConfigs = this.config.accessAllowedConfigs || [];
        this.config.accessAllowedTabs = this.config.accessAllowedTabs || [];
        let len = 0;
        for (const id of this.config.accessAllowedConfigs) {
            const obj = await this.getForeignObjectAsync(`system.adapter.${id}`);
            if (obj?.acl && obj.acl.owner !== this.config.defaultUser) {
                obj.acl.owner = this.config.defaultUser;
                await this.setForeignObjectAsync(`system.adapter.${id}`, obj);
                len++;
            }
        }
        for (const id of this.config.accessAllowedTabs) {
            if (id.startsWith('devices.')) {
                // change rights of all `alias.*`
                len += await this.applyRightsToObjects('alias', ['state', 'channel']);
            }
            else if (id.startsWith('javascript.')) {
                // change rights of all script.js.*
                len += await this.applyRightsToObjects('javascript', ['script', 'channel']);
            }
            else if (id.startsWith('fullcalendar.')) {
                // change rights of all fullcalendar.*
                len += await this.applyRightsToObjects('fullcalendar', ['schedule']);
            }
            else if (id.startsWith('scenes.')) {
                // change rights of all scenes.*
                len += await this.applyRightsToObjects('scenes', ['state', 'channel']);
            }
        }
        if (len) {
            this.log.info(`Updated ${len} objects`);
        }
    }
    /**
     * Read news from the server and register them as notifications
     */
    async updateNews() {
        if (this.timerNews) {
            this.clearTimeout(this.timerNews);
            this.timerNews = undefined;
        }
        this.checkNodeJsVersion().catch(e => this.log.warn(`Cannot check node.js versions: ${e}`));
        let oldNews;
        let newEtag;
        const oldEtag = (await this.getStateAsync('info.newsETag'))?.val;
        const newsHashUrl = 'https://iobroker.live/repo/news-hash.json';
        const newsUrl = 'https://iobroker.live/repo/news.json';
        let etag;
        try {
            const res = await axios_1.default.get(newsHashUrl, {
                timeout: 13_000,
                validateStatus: status => status < 400,
            });
            etag = res.data;
        }
        catch (e) {
            this.log.warn(`Cannot update news from ${newsHashUrl}: ${getRequestErrorText(e)}`);
        }
        let _newNews;
        if (etag && etag.hash !== oldEtag) {
            newEtag = etag.hash;
            try {
                const res = await axios_1.default.get(newsUrl, {
                    timeout: 14_000,
                    validateStatus: status => status < 400,
                });
                _newNews = res.data;
            }
            catch (e) {
                this.log.warn(`Cannot update news from ${newsUrl}: ${getRequestErrorText(e)}`);
            }
        }
        else {
            newEtag = oldEtag;
            _newNews = [];
        }
        const newNews = Array.isArray(_newNews) ? _newNews : [];
        const newsState = await this.getStateAsync('info.newsFeed');
        try {
            oldNews = newsState?.val ? JSON.parse(newsState.val) : [];
        }
        catch {
            oldNews = [];
        }
        const originalOldNews = JSON.stringify(oldNews);
        const lastState = await this.getStateAsync('info.newsLastId');
        // find time of last ID
        let time = '';
        if (lastState?.val) {
            const item = oldNews.find(item => item.id === lastState.val);
            if (item) {
                time = item.created;
            }
        }
        try {
            // add all IDs newer than last seen
            newNews.forEach(item => {
                if (!lastState || !time || item.created > time) {
                    if (!oldNews.find(it => it.created === item.created)) {
                        oldNews.push(item);
                    }
                }
            });
            oldNews.sort((a, b) => (a.created > b.created ? -1 : a.created < b.created ? 1 : 0));
            // delete news older than 3 months
            let i;
            for (i = oldNews.length - 1; i >= 0; i--) {
                if (Date.now() - new Date(oldNews[i].created).getTime() > 180 * 24 * 3_600_000) {
                    oldNews.splice(i, 1);
                }
            }
            if (originalOldNews !== JSON.stringify(oldNews)) {
                await this.registerNewsNotifications(oldNews, lastState?.val);
                await this.setStateAsync('info.newsFeed', JSON.stringify(oldNews), true);
            }
            if (newEtag !== oldEtag) {
                await this.setStateAsync('info.newsETag', newEtag, true);
            }
        }
        catch (e) {
            this.log.warn(`Cannot update news: ${getRequestErrorText(e)}`);
        }
        this.timerNews = this.setTimeout(() => this.updateNews(), 24 * ONE_HOUR_MS + 1);
    }
    /**
     * Add the news to the notification system
     *
     * @param messages sorted news
     * @param lastMessageId lastMessageId, all after this has already been seen
     */
    async registerNewsNotifications(messages, lastMessageId) {
        const adapters = await this.getObjectViewAsync('system', 'adapter', {
            startkey: 'system.adapter.\u0000',
            endkey: 'system.adapter.\u9999',
        });
        const operatingSystem = (0, node_os_1.platform)();
        const instances = await this.getObjectViewAsync('system', 'instance', {
            startkey: 'system.adapter.\u0000',
            endkey: 'system.adapter.\u9999',
        });
        const activeRepo = (await this.getForeignObjectAsync('system.config'))?.common.activeRepo;
        const uuid = (await this.getForeignObjectAsync('system.meta.uuid'))?.native.uuid;
        const nodeVersion = process.version;
        const npmVersion = await this.getNpmVersion();
        const jsControllerVersion = this.getJsControllerVersion();
        const today = Date.now();
        // Number of objects, counted only if a message needs it
        let noObjects = null;
        for (const message of messages) {
            if (!message) {
                continue;
            }
            if (message.id === lastMessageId) {
                break;
            }
            let showIt = true;
            if (showIt && message['date-start'] && new Date(message['date-start']).getTime() > today) {
                showIt = false;
            }
            else if (showIt && message['date-end'] && new Date(message['date-end']).getTime() < today) {
                showIt = false;
            }
            else if (showIt && message.conditions && Object.keys(message.conditions).length > 0) {
                Object.keys(message.conditions).forEach(key => {
                    if (!showIt) {
                        return;
                    }
                    const condition = message.conditions[key];
                    // js-controller is core infrastructure (always installed and active) and not a
                    // regular adapter, so its version cannot be looked up in the adapters list.
                    if (key === 'js-controller') {
                        if (condition === '!installed' || condition === '!active') {
                            showIt = false;
                        }
                        else if (condition === 'installed' || condition === 'active') {
                            showIt = true;
                        }
                        else if (jsControllerVersion) {
                            showIt = this.checkConditions(condition, jsControllerVersion);
                        }
                        return;
                    }
                    const adapter = adapters.rows.find(adapter => adapter.id === `system.adapter.${key}`);
                    if (!adapter && condition !== '!installed') {
                        showIt = false;
                    }
                    else if (adapter && condition === '!installed') {
                        showIt = false;
                    }
                    else if (adapter && condition === 'active') {
                        showIt = this.checkActive(key, instances);
                    }
                    else if (adapter && condition === '!active') {
                        showIt = !this.checkActive(key, instances);
                    }
                    else if (adapter?.value) {
                        showIt = this.checkConditions(condition, adapter.value.common.version);
                    }
                });
            }
            if (showIt && message['node-version']) {
                showIt = this.checkConditions(message['node-version'], nodeVersion);
            }
            if (showIt && message['npm-version']) {
                showIt = this.checkConditions(message['npm-version'], npmVersion);
            }
            if (showIt && message.os) {
                showIt = operatingSystem === message.os;
            }
            if (showIt && message.repo) {
                // If multi-repo
                if (Array.isArray(activeRepo)) {
                    showIt = activeRepo.includes(message.repo);
                }
                else {
                    showIt = activeRepo === message.repo;
                }
            }
            if (showIt && message.uuid) {
                if (Array.isArray(message.uuid)) {
                    showIt = uuid && message.uuid.find(msgUuid => uuid === msgUuid);
                }
                else {
                    showIt = !!(uuid && uuid === message.uuid);
                }
            }
            if (showIt && message['objects-db-type']) {
                const objectsDbType = await this.getObjectsDbType();
                if (!message['objects-db-type'].includes(objectsDbType)) {
                    showIt = false;
                }
            }
            if (showIt && message['number-of-objects']) {
                if (noObjects === null) {
                    // count the objects in memory, and not load them all from the database again
                    await this.objectsLoaded;
                    noObjects = Object.keys(objects).length;
                }
                showIt = eval(`${noObjects} ${message['number-of-objects']}`);
            }
            if (showIt) {
                this.log.info(`register notification ${message.class}`);
                const title = message.title[systemLanguage] || message.title.en;
                const content = message.content[systemLanguage] || message.content.en;
                await this.registerNotification('admin', `${message.class}News`, `${title}\n${content}`);
            }
        }
    }
    /**
     * Check if the adapter is active
     *
     * @param adapterName name of the adapter
     * @param instances list of instances
     */
    checkActive(adapterName, instances) {
        return !!Object.keys(instances)
            .filter(id => id.startsWith(`adapter.system.${adapterName}.`))
            .find(id => instances.rows.find(row => id === row.id)?.value?.common.enabled);
    }
    /**
     * Check if conditions met
     *
     * @param condition condition to check
     * @param installedVersion installed version
     */
    checkConditions(condition, installedVersion) {
        if (condition.startsWith('equals')) {
            const vers = condition.substring(7, condition.length - 1).trim();
            return installedVersion === vers;
        }
        if (condition.startsWith('bigger') || condition.startsWith('greater')) {
            const vers = condition.substring(7, condition.length - 1).trim();
            try {
                return semver.gt(vers, installedVersion);
            }
            catch {
                return false;
            }
        }
        else if (condition.startsWith('smaller')) {
            const vers = condition.substring(8, condition.length - 1).trim();
            try {
                return semver.lt(installedVersion, vers);
            }
            catch {
                return false;
            }
        }
        else if (condition.startsWith('between')) {
            const vers1 = condition.substring(8, condition.indexOf(',')).trim();
            const vers2 = condition.substring(condition.indexOf(',') + 1, condition.length - 1).trim();
            try {
                return semver.gte(installedVersion, vers1) && semver.lte(installedVersion, vers2);
            }
            catch {
                return false;
            }
        }
        else {
            return true;
        }
    }
    /**
     * Get the objects db type
     */
    async getObjectsDbType() {
        const hostAlive = await this.getForeignStateAsync(`system.host.${this.host}.alive`);
        if (!hostAlive?.val) {
            return 'jsonl';
        }
        const diagData = await this.sendToHostAsync(this.host, 'getDiagData', 'normal');
        // a host that does not answer is treated like one that is offline
        return diagData?.objectsType || 'jsonl';
    }
    /**
     * Get the installed js-controller version. The controller is core infrastructure and not a
     * regular adapter, so its version cannot be read from the `system.adapter.*` objects.
     */
    getJsControllerVersion() {
        try {
            return getInstalledInfo()['js-controller']?.version || '';
        }
        catch (e) {
            this.log.warn(`Cannot determine js-controller version: ${e.toString()}`);
            return '';
        }
    }
    /**
     * Get the current npm version from the controller
     */
    async getNpmVersion() {
        const hostAlive = await this.getForeignStateAsync(`system.host.${this.host}.alive`);
        if (!hostAlive?.val) {
            throw new Error('Host is offline');
        }
        const hostInfo = await this.sendToHostAsync(this.host, 'getHostInfo', {});
        if (!hostInfo?.NPM) {
            throw new Error('Host did not report its npm version');
        }
        return hostInfo.NPM;
    }
    sendToHost(hostName, command, message, callback) {
        // The same argument normalization as in the js-controller
        if (typeof message === 'function' && callback === undefined) {
            callback = message;
            message = undefined;
        }
        if (message === undefined) {
            message = command;
            command = 'send';
        }
        // Only requests with a callback function can wait for an answer. Broadcasts (hostName === null) are never
        // answered, and relayed callbacks (objects) are answered by the host directly to the original sender.
        if (!this.ciSystem || !hostName || typeof callback !== 'function') {
            super.sendToHost(hostName, command, message, callback);
            return;
        }
        const cb = callback;
        const hostId = hostName.startsWith('system.host.') ? hostName : `system.host.${hostName}`;
        void this.getForeignState(`${hostId}.alive`, (_err, state) => {
            if (state?.val) {
                super.sendToHost(hostName, command, message, cb);
                return;
            }
            this.log.debug(`[CI] Host "${hostId}" is not alive: request "${command}" is answered immediately with timeout`);
            // The answers to "getRepository" and "getInstalled" are converted by the compact commands of socket-classes
            // into a map of adapters without looking at an "error" property. Answer with an empty map there,
            // so the GUI gets "no adapters" (as after its read timeout) instead of a fake adapter named "error".
            const answer = command === 'getRepository' || command === 'getInstalled' ? {} : { error: 'timeout' };
            cb(answer);
        });
    }
    async checkNodeJsVersion() {
        // allow only one admin instance to check the versions for every host
        if (this.instance !== 0) {
            const objs = await this.getObjectViewAsync('system', 'instance', {
                startkey: 'system.adapter.admin.',
                endkey: 'system.adapter.admin.\u9999',
            });
            let min = null;
            // find the lowest active instance on the same host
            for (const row of objs.rows) {
                const obj = row.value;
                if (obj?.common.enabled && obj.common.host === this.host) {
                    const instance = parseInt(row.id.split('.').pop() || '', 10);
                    if (min === null || min < instance) {
                        min = instance;
                    }
                }
            }
            if (this.instance !== min) {
                return;
            }
        }
        const response = await (0, axios_1.default)('https://nodejs.org/download/release/index.json');
        const result = {
            nodeNewest: '',
            nodeNewestNext: '',
            npmNewest: '',
            npmNewestNext: '',
            npmCurrent: '',
            nodeCurrent: process.version,
        };
        try {
            result.npmCurrent = await this.getNpmVersion();
        }
        catch (error) {
            this.log.warn(`Cannot get current npm version: ${error.toString()}`);
        }
        // https://nodejs.org/download/release/index.json
        // detect a new version of the same major version and new major version (that is allowed by ioBroker)
        try {
            const recommendedVersions = await this.getRecommendedVersions();
            // find newest suggested version
            const nodeNewestNext = response.data.find(item => item.version.startsWith(`v${recommendedVersions.node}.`));
            const nodeCurrentMajor = process.version.split('.')[0];
            const nodeNewest = response.data.find(item => item.version.startsWith(`${nodeCurrentMajor}.`));
            if (nodeNewestNext) {
                result.nodeNewestNext = nodeNewestNext.version;
            }
            if (nodeNewest) {
                result.nodeNewest = nodeNewest.version;
            }
            // find newest suggested version
            const npmNewestNext = nodeNewestNext || response.data.find(item => item.npm.startsWith(`${recommendedVersions.npm}.`));
            const npmNewest = response.data.find(item => item.version === process.version);
            if (npmNewestNext) {
                result.npmNewestNext = npmNewestNext.npm;
            }
            if (npmNewest) {
                result.npmNewest = npmNewest.npm;
            }
            const prefix = `system.host.${this.host}.versions`;
            await this.setForeignObjectNotExistsAsync(prefix, {
                type: 'channel',
                common: {
                    name: {
                        en: 'Node.js/Npm versions',
                        de: 'Node.js/Npm Versionen',
                        ru: 'Node.js/Npm версии',
                        pt: 'Versões Node.js/Npm',
                        nl: 'Node.js/Npm versions',
                        fr: 'Node.js/Npm versions',
                        it: 'Node.js/Npm versioni',
                        es: 'Node.js/Npm versiones',
                        pl: 'Wersja node.js/Npm',
                        uk: 'Версії Node.js/Npm',
                        'zh-cn': '页: 1',
                    },
                },
                native: {},
            });
            const states = [
                {
                    _id: 'nodeCurrent',
                    type: 'state',
                    common: {
                        role: 'state',
                        name: {
                            en: 'Current node.js version',
                            de: 'Aktuelle node.js Version',
                            ru: 'Текущая версия node.js',
                            pt: 'Versão atual do node.js',
                            nl: 'Current Node',
                            fr: 'Version actuelle node.js',
                            it: 'Versione attuale node.js',
                            es: 'Versión actual node.js',
                            pl: 'Aktualna wersja.js',
                            uk: 'Поточна версія вузла',
                            'zh-cn': '目前没有。',
                        },
                        type: 'string',
                        read: true,
                        write: false,
                        def: '',
                    },
                    native: {},
                },
                {
                    _id: 'nodeNewest',
                    type: 'state',
                    common: {
                        role: 'state',
                        name: {
                            en: 'Newest node.js version',
                            de: 'Neueste node.js Version',
                            ru: 'Новейшая версия node.js',
                            pt: 'Mais recente versão node.js',
                            nl: 'Nieuwste node',
                            fr: 'Nouvelle version node.js',
                            it: 'Nuova versione node.js',
                            es: 'Versión más reciente node.js',
                            pl: 'Najnowsza wersja węzła.js',
                            uk: 'Остання версія вузла',
                            'zh-cn': '最新版本',
                        },
                        type: 'string',
                        read: true,
                        write: false,
                        def: '',
                    },
                    native: {},
                },
                {
                    _id: 'nodeNewestNext',
                    type: 'state',
                    common: {
                        role: 'state',
                        name: {
                            en: 'Newest next major node.js version',
                            de: 'Neueste nächste große node.js Version',
                            ru: 'Новейшая следующая версия node.js',
                            pt: 'Mais nova versão principal node.js',
                            nl: 'Nieuwste volgende grote node',
                            fr: 'Nouvelle prochaine version node.js',
                            it: 'Nuova versione principale node.js',
                            es: 'Versión más reciente node.js',
                            pl: 'Najnowsza wersja węzła.js',
                            uk: 'Новейшая наступна версія вузла',
                            'zh-cn': '今后最新的重要内容。',
                        },
                        type: 'string',
                        read: true,
                        write: false,
                        def: '',
                    },
                    native: {},
                },
                {
                    _id: 'npmCurrent',
                    type: 'state',
                    common: {
                        role: 'state',
                        name: {
                            en: 'Current npm version',
                            de: 'Aktuelle Version',
                            ru: 'Текущая версия npm',
                            pt: 'Versão actual npm',
                            nl: 'Current Npm versie',
                            fr: 'Version actuelle npm',
                            it: 'Versione npm attuale',
                            es: 'Versión actual npm',
                            pl: 'Aktualna wersja',
                            uk: 'Поточна версія npm',
                            'zh-cn': '目前的印本',
                        },
                        type: 'string',
                        read: true,
                        write: false,
                        def: '',
                    },
                    native: {},
                },
                {
                    _id: 'npmNewest',
                    type: 'state',
                    common: {
                        role: 'state',
                        name: {
                            en: 'Newest npm version',
                            de: 'Neueste Version',
                            ru: 'Новейшая версия npm',
                            pt: 'Versão mais recente npm',
                            nl: 'Newest Npm versie',
                            fr: 'Nouvelle version npm',
                            it: 'Nuova versione npm',
                            es: 'Versión más reciente npm',
                            pl: 'Wersja nowa',
                            uk: 'Остання версія npm',
                            'zh-cn': '最新版本',
                        },
                        type: 'string',
                        read: true,
                        write: false,
                        def: '',
                    },
                    native: {},
                },
                {
                    _id: 'npmNewestNext',
                    type: 'state',
                    common: {
                        role: 'state',
                        name: {
                            en: 'Newest next major NPM version',
                            de: 'Neueste nächste große NPM-Version',
                            ru: 'Новейшая следующая крупная версия NPM',
                            pt: 'Mais nova versão principal do NPM',
                            nl: 'NPM',
                            fr: 'La version la plus récente',
                            it: 'Nuova versione NPM',
                            es: 'Versión NPM más reciente',
                            pl: 'Nowa wersja NPM',
                            uk: 'Новейша наступна велика версія NPM',
                            'zh-cn': '下一次主要国家预防计划',
                        },
                        type: 'string',
                        read: true,
                        write: false,
                        def: '',
                    },
                    native: {},
                },
            ];
            for (const state of states) {
                await this.setForeignObjectNotExistsAsync(`${prefix}.${state._id}`, state);
            }
            for (const [key, value] of Object.entries(result)) {
                await this.setForeignStateAsync(`${prefix}.${key}`, value.replace(/^v/, ''), true);
            }
        }
        catch {
            this.log.warn('Cannot check node.js/npm version');
        }
    }
    getData(callback) {
        this.log.debug('requesting all objects');
        this.getObjectList({ include_docs: true }, (_err, res) => {
            this.log.debug('received all objects');
            if (res) {
                objects = {};
                let tmpPath = '';
                for (const row of res.rows) {
                    objects[row.doc._id] = row.doc;
                    if (row.doc.type === 'instance' && row.doc.common?.tmpPath) {
                        if (tmpPath) {
                            this.log.warn('tmpPath has multiple definitions!!');
                        }
                        tmpPath = row.doc.common.tmpPath;
                    }
                }
                // Some adapters want access on specified tmp directory
                if (tmpPath) {
                    this.config.tmpPath = tmpPath;
                    this.config.tmpPathAllow = true;
                }
                void this.createUpdateInfo().then(() => this.writeUpdateInfo());
            }
            if (callback) {
                callback(this);
            }
        });
    }
    /**
     * Writes into `system.repositories` when the host read the active repositories (`repoReadTime`).
     *
     * The host writes the object every time it was asked to read the repositories, with `ts` of that
     * moment, but without `repoReadTime` - a new `json` of a changed repository even drops the old one.
     * It was only written by the automatic update of admin, so after "Check adapters for updates" or
     * `iobroker update` the GUI showed when the repository was generated, which does not change with a
     * click (#3729). So every write of the object that is newer than its `repoReadTime` counts as a read.
     * The write of the stamp itself has a `ts` close to it and is not stamped again.
     *
     * The given object is stamped in place, so the objects in memory, which the GUI reads right after
     * the update, already have it. The database gets it with a small extend, not the whole object again.
     *
     * js-controller 8 sets `repoReadTime` itself, in `repoInfo` of the entry: its entries have no `json` and
     * are left alone.
     *
     * @param obj the new `system.repositories`
     */
    stampRepositoryReadTime(obj) {
        const repositories = obj.native?.repositories;
        const activeRepo = objects['system.config']?.common?.activeRepo;
        if (!repositories || !obj.ts || !activeRepo) {
            return;
        }
        const readTime = new Date(obj.ts).toISOString();
        const stamped = [];
        for (const repo of Array.isArray(activeRepo) ? activeRepo : [activeRepo]) {
            const repoInfo = repositories[repo]?.json?._repoInfo;
            if (!repoInfo) {
                // not read yet
                continue;
            }
            const stampedTime = repoInfo.repoReadTime ? new Date(repoInfo.repoReadTime).getTime() : NaN;
            // also an invalid time is stamped again
            if (!(obj.ts - stampedTime <= REPO_READ_TIME_TOLERANCE_MS)) {
                repoInfo.repoReadTime = readTime;
                stamped.push(repo);
            }
        }
        if (stamped.length) {
            this.writeRepositoryReadTime(stamped, readTime).catch(e => this.log.error(`Cannot write the read time of the repositories: ${e.message}`));
        }
    }
    /**
     * Writes the read time of the given repositories into `system.repositories` in the database.
     *
     * The whole object is written. `extendForeignObject` cannot be used: js-controller replaces
     * `native.repositories` completely with what is given, which would delete the links and the
     * content of all repositories.
     *
     * @param repos the repositories that were read, e.g. `['stable']`
     * @param readTime when they were read, ISO string
     */
    async writeRepositoryReadTime(repos, readTime) {
        const obj = await this.getForeignObjectAsync('system.repositories');
        const repositories = obj?.native?.repositories;
        if (!obj || !repositories) {
            return;
        }
        let changed = false;
        for (const repo of repos) {
            const repoInfo = repositories[repo]?.json?._repoInfo;
            // the object in the database could be newer and read later: do not set an older time
            if (repoInfo &&
                (!repoInfo.repoReadTime || new Date(repoInfo.repoReadTime).getTime() < new Date(readTime).getTime())) {
                repoInfo.repoReadTime = readTime;
                changed = true;
            }
        }
        if (changed) {
            await this.setForeignObjectAsync('system.repositories', obj);
            this.log.debug(`Read time of the repositories ${repos.join(', ')}: ${readTime}`);
        }
    }
    async checkRevokedVersions(repository) {
        try {
            const adapters = Object.keys(repository);
            const instances = await this.getObjectViewAsync('system', 'instance', {
                startkey: 'system.adapter.',
                endkey: 'system.adapter.\u9999',
            });
            for (const _adapter of adapters) {
                if (repository[_adapter].blockedVersions) {
                    // read the current version
                    if (Array.isArray(repository[_adapter].blockedVersions)) {
                        const instance = instances.rows.find(item => item.value?.common.name === _adapter && item.value.common.enabled);
                        if (instance?.value?.common?.version) {
                            for (let i = 0; i < repository[_adapter].blockedVersions.length; i++) {
                                try {
                                    if (semver.satisfies(instance.value.common.version, repository[_adapter].blockedVersions[i])) {
                                        // stop all instances
                                        for (let k = 0; k < instances.rows.length; k++) {
                                            const obj = instances.rows[k].value;
                                            if (obj?.common.enabled && obj.common.name === _adapter) {
                                                obj.common.enabled = false;
                                                await this.setForeignObjectAsync(obj._id, obj);
                                                this.log.warn(`Instance ${obj._id.replace('system.adapter.', '')} was disabled because blocked. Please update ${_adapter} to newer or available version`);
                                                const hostAlive = await this.getForeignStateAsync(`system.host.${obj.common.host}.alive`);
                                                if (hostAlive?.val) {
                                                    this.sendToHost(obj.common.host, 'addNotification', {
                                                        scope: 'system',
                                                        category: 'accessErrors', // change to 'blocked' when js-controller 4.1. released
                                                        instance: obj._id,
                                                        message: `Instance version was blocked. Please check for updates and update before restarting the instance`,
                                                    });
                                                }
                                                else {
                                                    this.log.warn(`Cannot add notification to ${obj.common.host} as it is offline`);
                                                }
                                            }
                                        }
                                    }
                                }
                                catch {
                                    this.log.error(`Cannot check revoked versions: ${repository[_adapter].blockedVersions[i]}`);
                                    // ignore
                                }
                            }
                        }
                    }
                    else {
                        this.log.error(`Invalid blockedVersions for ${_adapter}: ${JSON.stringify(repository[_adapter].blockedVersions)}. Expected array like ["<= 3.17.4"] or also ["~3.14.0", "~3.15.0", "~3.16.0"]`);
                    }
                }
            }
        }
        catch (e) {
            this.log.error(`Cannot check revoked versions: ${e.toString()}`);
        }
    }
    restartRepoUpdate() {
        // start the next cycle
        if (this.config.autoUpdate) {
            if (this.timerRepo) {
                this.clearTimeout(this.timerRepo);
                this.timerRepo = undefined;
            }
            this.log.debug(`Next repo update on ${new Date(Date.now() + this.config.autoUpdate * ONE_HOUR_MS + 1).toLocaleString()}`);
            this.timerRepo = this.setTimeout(async () => {
                this.timerRepo = null;
                await this.updateRegister();
            }, this.config.autoUpdate * ONE_HOUR_MS + 1);
        }
    }
    async getRecommendedVersions() {
        // Check if the host running
        const hostAlive = await this.getForeignStateAsync(`system.host.${this.host}.alive`);
        if (!hostAlive?.val) {
            return {
                node: CURRENT_MAX_MAJOR_NODEJS,
                npm: CURRENT_MAX_MAJOR_NPM,
            };
        }
        const repository = await this.sendToHostAsync(this.host, 'getRepository', {});
        const repoInfo = repository?._repoInfo;
        if (repoInfo?.recommendedVersions) {
            return {
                node: parseInt(String(repoInfo.recommendedVersions.nodeJsRecommended), 10) || CURRENT_MAX_MAJOR_NODEJS,
                npm: parseInt(String(repoInfo.recommendedVersions.npmRecommended), 10) || CURRENT_MAX_MAJOR_NPM,
            };
        }
        return {
            node: CURRENT_MAX_MAJOR_NODEJS,
            npm: CURRENT_MAX_MAJOR_NPM,
        };
    }
    /**
     * Read repository information from the active repository
     */
    async updateRegister() {
        if (lastRepoUpdate && Date.now() - lastRepoUpdate < 3600000) {
            this.log.error('Automatic repository update is not allowed more than once an hour');
            this.restartRepoUpdate();
            return;
        }
        lastRepoUpdate = Date.now();
        try {
            const systemConfig = await this.getForeignObjectAsync('system.config');
            if (systemConfig?.common) {
                try {
                    const repos = await this.getForeignObjectAsync('system.repositories');
                    if (!repos || repos.ts === undefined) {
                        // start the next cycle
                        this.restartRepoUpdate();
                        return;
                    }
                    // Check if repositories exist
                    let exists = false;
                    const active = systemConfig.common.activeRepo;
                    // if repo is valid and actual
                    if (Array.isArray(active)) {
                        if (Date.now() < repos.ts + this.config.autoUpdate * ONE_HOUR_MS &&
                            !active.find(repo => !(0, repositories_1.isRepositoryRead)(repos?.native?.repositories?.[repo]))) {
                            exists = true;
                        }
                    }
                    else if ((0, repositories_1.isRepositoryRead)(repos?.native?.repositories?.[active]) &&
                        Date.now() < repos.ts + this.config.autoUpdate * ONE_HOUR_MS) {
                        exists = true;
                    }
                    if (!exists) {
                        this.log.info('Request actual repository...');
                        // first check if the host is running
                        const aliveState = await this.getForeignStateAsync(`system.host.${this.host}.alive`);
                        if (!aliveState?.val) {
                            this.log.error('Host is not alive');
                            // start the next cycle
                            this.restartRepoUpdate();
                            return;
                        }
                        // request repo from host
                        this.sendToHost(this.host, 'getRepository', {
                            repo: active,
                            update: true,
                        }, _repository => {
                            if ((typeof _repository === 'string' || _repository instanceof Error) &&
                                _repository.toString().includes(ERROR_PERMISSION)) {
                                this.log.error('May not read "getRepository"');
                            }
                            else {
                                // The read time is written with the new `system.repositories`, see `stampRepositoryReadTime`
                                this.log.info('Repository received successfully.');
                                socket?.repoUpdated();
                                this.checkRevokedVersions(_repository).catch(e => this.log.error(`Cannot check revoked versions: ${e}`));
                            }
                            // start the next cycle
                            this.restartRepoUpdate();
                        });
                    }
                    else if (this.config.autoUpdate) {
                        let interval = repos.ts + this.config.autoUpdate * ONE_HOUR_MS - Date.now() + 1;
                        if (interval > 0x7fffffff) {
                            interval = 0x7fffffff;
                        }
                        this.log.debug(`Next repo update on ${new Date(Date.now() + interval).toLocaleString()}`);
                        if (this.timerRepo) {
                            this.clearTimeout(this.timerRepo);
                        }
                        this.timerRepo = this.setTimeout(async () => {
                            this.timerRepo = undefined;
                            await this.updateRegister();
                        }, interval);
                    }
                }
                catch (err) {
                    this.log.error(`May not read "system.repositories": ${err.toString()}`);
                }
            }
        }
        catch {
            this.log.error('May not read "system.config"');
        }
    }
    /**
     * Initialize the adapter
     */
    init() {
        this.config.defaultUser = this.config.defaultUser || 'admin';
        if (!this.config.defaultUser.match(/^system\.user\./)) {
            this.config.defaultUser = `system.user.${this.config.defaultUser}`;
        }
        (0, objectFixes_1.verifyAdapterCore)(this).catch((e) => this.log.warn(`Cannot check @adapter-core version: ${e?.message}`));
        (0, objectFixes_1.checkCommonObjects)(this).catch((e) => this.log.warn(`Cannot check common objects: ${e?.message}`));
        this.objectsLoaded = new Promise(resolve => this.getData(adapter => {
            resolve();
            webServer = new web_1.default(adapter.config, adapter, this.initSocket.bind(this), { systemLanguage });
        }));
        if (this.config.accessApplyRights &&
            this.config.accessLimit &&
            !this.config.auth &&
            this.config.defaultUser !== 'system.user.admin') {
            this.applyRights().catch((e) => this.log.warn(`Cannot apply rights: ${e?.message}`));
        }
        // By default, update repository every 24 hours
        if (this.config.autoUpdate === undefined || this.config.autoUpdate === null) {
            this.config.autoUpdate = 24;
        }
        // interval in hours
        this.config.autoUpdate = Number(this.config.autoUpdate) || 0;
        if (this.config.autoUpdate && this.config.autoUpdate < 4) {
            this.config.autoUpdate = 4; // only every 4 hours - it is a minimal update interval
        }
        else if (this.config.autoUpdate > 590) {
            // 0x7FFFFFFF / ONE_HOUR_MS = 596
            this.config.autoUpdate = 590; // max interval is 2147483647 milliseconds
        }
        // check info.connected
        void this.getObjectAsync('info.connected').then(obj => {
            if (!obj) {
                const packageJson = JSON.parse((0, node_fs_1.readFileSync)(`${__dirname}/../io-package.json`).toString('utf8'));
                const obj = packageJson.instanceObjects.find((o) => o._id === 'info.connected');
                if (obj) {
                    return this.setObjectAsync(obj._id, obj);
                }
            }
        });
        if (this.config.autoUpdate) {
            void this.updateRegister().catch(e => this.log.error(`Cannot update repository: ${e}`));
        }
        void this.updateNews().catch(e => this.log.error(`Cannot update news: ${e.response ? e.response.data : e.message || e.code}`));
        (0, objectFixes_1.updateIcons)(this);
        void (0, objectFixes_1.validateUserData0)(this).catch(e => this.log.error(`Cannot validate 0_userdata: ${e}`));
        void (0, objectFixes_1.updateDevicesObject)(this).catch(e => this.log.error(`Cannot update devices objects: ${e}`));
        void this.checkWellKnownPasswords().catch(e => this.log.error(`Cannot check well known passwords: ${e}`));
        if (this.config.disableHealth) {
            void (0, monitor_1.clearHealth)(this).catch(e => this.log.warn(`Cannot clear the system health: ${e}`));
        }
        else {
            void this.startHealth().catch(e => this.log.error(`Cannot watch the system health: ${e}`));
        }
        this.subscribeForeignObjects(`system.adapter.${this.namespace}.plugins.sentry.enabled`);
    }
    async checkWellKnownPasswords() {
        if (process.platform !== 'linux') {
            return;
        }
        const found = await (0, checkLinuxPass_1.checkWellKnownPasswords)();
        if (found) {
            this.changedPasswords = this.changedPasswords.filter(item => item.login !== found.login && item.password !== found.password);
            this.changedPasswords.push(found);
            await this.registerNotification('admin', 'wellKnownPassword', adapter_core_1.I18n.translate('User: %s', found.login), {
                contextData: {
                    admin: {
                        notification: {
                            login: found.login,
                            password: found.password,
                            offlineMessage: adapter_core_1.I18n.getTranslatedObject('Offline message', found.login),
                        },
                    },
                },
            });
        }
    }
}
if (require.main !== module) {
    // Export the constructor in compact mode
    module.exports = (options) => new Admin(options);
}
else {
    // otherwise start the instance directly
    (() => new Admin())();
}
//# sourceMappingURL=main.js.map