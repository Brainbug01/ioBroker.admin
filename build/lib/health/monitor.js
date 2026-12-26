"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.HealthMonitor = exports.HEALTH_CHANNEL = exports.TIMING = void 0;
exports.clearHealth = clearHealth;
const audit_1 = require("./audit");
const house_1 = require("./house");
const checks_1 = require("./checks");
const report_1 = require("./report");
/** The timing of the monitor, in ms */
exports.TIMING = {
    /** How often the states of the hosts and instances are read */
    tick: 10_000,
    /** How often the objects of the instances and hosts, and the notifications of the hosts, are read again */
    objects: 60_000,
    /** The first deep check waits this long after the start of admin: the system is busy then */
    firstAudit: 2 * 60_000,
    /** After a deep check failed, it is tried again after this time */
    retry: 5 * 60_000,
    /** An error of a host or an instance is notified only when it lasted this long: an update stops an instance for a while */
    notifyAfter: 5 * 60_000,
    /** How long a host may take to tell its notifications */
    hostTimeout: 5_000,
    /** How long a host may take to list its adapters: it reads the io-package.json of each and asks the other hosts */
    installedTimeout: 20_000,
};
/** The objects that the monitor writes, below the namespace of the instance */
exports.HEALTH_CHANNEL = 'health';
const REPORT = `${exports.HEALTH_CHANNEL}.report`;
const CHECK = `${exports.HEALTH_CHANNEL}.check`;
const RUNNING = `${exports.HEALTH_CHANNEL}.running`;
/** The states with what the monitor found */
const RESULTS = [
    REPORT,
    RUNNING,
    ...['problems', 'errors', 'warnings', 'score', 'lastCheck'].map(name => `${exports.HEALTH_CHANNEL}.${name}`),
];
/**
 * Admin does not watch the system health any more (`native.disableHealth`): what was found before is not true for
 * long, so the states are emptied. The settings of the health in the channel stay for the day it is switched on again.
 *
 * @param adapter the admin adapter
 */
async function clearHealth(adapter) {
    await Promise.all(RESULTS.map(async (id) => {
        const state = await adapter.getStateAsync(id);
        if (state && state.val !== null) {
            await adapter.setStateAsync(id, null, true);
        }
    }));
}
/** The live issues that can wait for a notification: the notifications of the hosts are notifications already */
const NOT_NOTIFIED = ['notification'];
/** Reads states in parts: a large system has thousands of sensor states. A part that fails is left out. */
async function readStates(adapter, ids) {
    const parts = [];
    for (let i = 0; i < ids.length; i += 1000) {
        parts.push(ids.slice(i, i + 1000));
    }
    const results = await Promise.all(parts.map(part => adapter.getForeignStatesAsync(part).catch(() => ({}))));
    return Object.assign({}, ...results);
}
/** The first characters of the IDs of states, for {@link readStateIds} */
const STATE_ID_STARTS = [...'0123456789_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'];
/**
 * For a pattern, js-controller takes the IDs from the state objects, so a state without an object is never returned.
 * Only its maintenance mode (for the admin user) reads the IDs from the states database. The types of the adapter do
 * not know `maintenance`, hence no literal argument.
 */
const ALL_STATES = { user: 'system.user.admin', maintenance: true };
/**
 * The IDs of all states, also of those without an object (see {@link ALL_STATES}). An adapter can read states only
 * with their values: they are read by the first character of their ID, one after the other, so that a large system
 * does not send all values at once, and only the IDs are kept. A part that fails is left out.
 */
async function readStateIds(adapter) {
    const ids = new Set();
    for (const start of STATE_ID_STARTS) {
        const states = await adapter
            .getForeignStatesAsync(`${start}*`, ALL_STATES)
            .catch(() => ({}));
        Object.keys(states).forEach(id => ids.add(id));
    }
    return [...ids];
}
function rowsOf(view) {
    return Object.fromEntries((view?.rows || []).filter(row => row.value).map(row => [row.id, row.value]));
}
class HealthMonitor {
    adapter;
    options;
    timing;
    settings = (0, report_1.readSettings)(null);
    audit = null;
    auditing = null;
    failedAt = 0;
    /** When the last deep check finished, also before a restart of admin */
    lastCheck = 0;
    startedAt = Date.now();
    hosts = [];
    inspections = new Map();
    notes = new Map();
    /** The hosts on which instances should run: an offline one costs more */
    daemonHosts = new Set();
    live = { issues: [], incomplete: true, pending: false, startingUntil: 0 };
    objectsAt = 0;
    timer;
    ticking = false;
    stopped = false;
    written = '';
    report = null;
    /** Only the first enabled admin instance that watches the health sends notifications */
    notifies = false;
    /** The errors of the hosts and instances that were notified and are still there */
    notifiedIssues = new Set();
    /** The errors of the deep check that were notified and are still there */
    notifiedFindings = new Set();
    /** When the errors of the hosts and instances were seen first */
    firstSeen = new Map();
    constructor(adapter, options) {
        this.adapter = adapter;
        this.options = options;
        this.timing = { ...exports.TIMING, ...options.timing };
    }
    /** Read the settings and the last report, then watch */
    async start() {
        const obj = await this.adapter.getObjectAsync(exports.HEALTH_CHANNEL);
        this.settings = (0, report_1.readSettings)(obj?.native);
        try {
            const state = await this.adapter.getStateAsync(REPORT);
            const last = JSON.parse(typeof state?.val === 'string' ? state.val : 'null');
            this.lastCheck = last?.checkedAt || 0;
            // what counted before the restart counts until the next deep check
            if (last?.checkedAt && Array.isArray(last.findings)) {
                this.audit = {
                    findings: last.findings,
                    checkedAt: last.checkedAt,
                    names: {},
                    skipped: [],
                    restored: true,
                    // a weak signal that was reported stays reported if it is still weak at the next check
                    weakSignals: Object.fromEntries(last.findings
                        .filter(finding => finding.check === 'weakSignal')
                        .map(finding => [finding.subject, last.checkedAt - audit_1.WEAK_AFTER])),
                };
            }
            // what was reported before the restart was notified already
            (last?.issues || [])
                .filter(item => item.severity === 'error')
                .forEach(item => this.notifiedIssues.add(item.id));
            (last?.findings || [])
                .filter(item => item.severity === 'error')
                .forEach(item => this.notifiedFindings.add(item.id));
        }
        catch {
            // no report yet
        }
        await this.adapter.setStateAsync(RUNNING, false, true);
        this.timer = this.adapter.setInterval(() => void this.tick(), this.timing.tick);
        await this.tick();
    }
    stop() {
        this.stopped = true;
        if (this.timer) {
            this.adapter.clearInterval(this.timer);
            this.timer = undefined;
        }
    }
    /** What the GUI shows */
    /** How the user talks with Mio */
    get voice() {
        return this.settings.voice;
    }
    details(canChange) {
        return {
            settings: this.settings,
            canChange,
            // what is excepted is not shown either
            issues: (0, report_1.issuesWithoutExceptions)(this.live.issues, this.settings.exceptions),
            audit: this.audit && {
                ...this.audit,
                findings: (0, report_1.applyExceptions)(this.audit.findings, this.settings.exceptions),
            },
            running: !!this.auditing,
            report: this.report || (0, report_1.buildReport)(this.live, this.audit, this.settings, this.daemonHosts),
        };
    }
    /** All objects */
    async readAllObjects() {
        const list = await this.adapter.getObjectListAsync({ include_docs: true });
        const objects = {};
        for (const row of list?.rows || []) {
            if (row.doc) {
                objects[row.doc._id] = row.doc;
            }
        }
        return objects;
    }
    /**
     * The house for the page: the rooms with the devices that have a radio, and those with a finding of the last deep
     * check that is not hidden
     */
    async house() {
        const objects = await this.readAllObjects();
        const findings = (0, report_1.applyExceptions)(this.audit?.findings || [], this.settings.exceptions).filter(finding => !this.settings.ignored.includes(finding.id));
        return (0, house_1.buildHouse)(objects, findings);
    }
    /** Run the deep check now, or wait for the one that runs */
    check() {
        if (!this.auditing) {
            void this.adapter.setStateAsync(RUNNING, true, true).catch(() => { });
            this.auditing = (0, audit_1.runAudit)({
                getObjects: () => this.readAllObjects(),
                getStates: ids => readStates(this.adapter, ids),
                getStateIds: () => readStateIds(this.adapter),
                getUsages: this.options.getUsages,
                getAdapterHealth: this.options.getAdapterHealth,
                getBaseSettings: host => this.readBaseSettings(host),
                getInstalled: host => this.readInstalled(host),
                // js-controller compares the password, the hash is not read here
                checkPassword: async (user, password) => {
                    const answer = await this.adapter.checkPasswordAsync(user, password);
                    return Array.isArray(answer) ? answer[0] === true : answer === true;
                },
            }, this.settings.checksOff, Date.now, this.audit?.weakSignals)
                .then(async (audit) => {
                this.audit = audit;
                this.lastCheck = audit.checkedAt;
                this.failedAt = 0;
                try {
                    await this.releaseRecovered(audit);
                }
                catch (error) {
                    this.adapter.log.debug(`Cannot report the devices that are back again: ${String(error)}`);
                }
                return audit;
            }, (error) => {
                this.failedAt = Date.now();
                this.adapter.log.warn(`Cannot check the system health: ${error instanceof Error ? error.message : String(error)}`);
                throw error;
            })
                .finally(() => {
                this.auditing = null;
                void this.adapter.setStateAsync(RUNNING, false, true).catch(() => { });
                void this.publish();
            });
        }
        return this.auditing;
    }
    /**
     * A request of the GUI: `get` (the default) answers at once, `check` when the deep check is done and the hosts
     * and instances were read again, e.g. after a repair; `settings` changes the settings, if `canChange`; `house`
     * gives the rooms with their devices.
     *
     * @param request the message
     * @param request.cmd what to do
     * @param request.change the change of the settings
     * @param canChange may the user change the settings
     */
    async handle(request, canChange) {
        try {
            switch (request.cmd || 'get') {
                case 'get':
                    break;
                case 'house':
                    return { house: await this.house() };
                case 'check':
                    await this.check();
                    this.objectsAt = 0;
                    await this.tick();
                    break;
                case 'settings':
                    if (!canChange) {
                        return { error: 'No permission: only administrators may change what Mio checks' };
                    }
                    await this.change(request.change || {});
                    break;
                default:
                    return { error: `Unknown command "${request.cmd}"` };
            }
            return this.details(canChange);
        }
        catch (error) {
            return { error: error instanceof Error ? error.message : String(error) };
        }
    }
    /** Change the settings and store them */
    async change(change) {
        const obj = await this.adapter.getObjectAsync(exports.HEALTH_CHANNEL);
        // another admin instance or page may have changed them in the meantime
        this.settings = (0, report_1.changeSettings)((0, report_1.readSettings)(obj?.native), change);
        // the whole object: extendObject would merge the lists instead of replacing them
        await this.adapter.setObjectAsync(exports.HEALTH_CHANNEL, {
            type: 'channel',
            common: { name: 'System health', ...obj?.common },
            native: { ...this.settings },
        });
        await this.publish();
    }
    /**
     * After a deep check: the findings that waited until their device is reachable again and are gone are reported
     * again. That a finding is gone tells something only if the instance of the device runs and is connected, and no
     * host is starting: otherwise the entry stays.
     */
    async releaseRecovered(audit) {
        if (!this.settings.untilBack.length || this.live.startingUntil) {
            return;
        }
        const instances = new Set(this.settings.untilBack.map(report_1.untilBackInstance).filter(Boolean));
        const running = new Set();
        await Promise.all([...instances].map(async (instance) => {
            const [obj, states] = await Promise.all([
                this.adapter.getForeignObjectAsync(`system.adapter.${instance}`),
                readStates(this.adapter, [`system.adapter.${instance}.alive`, `${instance}.info.connection`]),
            ]);
            if (obj?.common?.enabled &&
                states[`system.adapter.${instance}.alive`]?.val === true &&
                states[`${instance}.info.connection`]?.val !== false) {
                running.add(instance);
            }
        }));
        const released = (0, report_1.releaseRecovered)(this.settings, audit.findings, (0, report_1.recoveryJudge)(this.settings, audit.skipped, this.live.startingUntil, running));
        if (released) {
            // through `change`: another page may have changed the settings in the meantime
            await this.change({ back: this.settings.untilBack.filter(id => !released.untilBack.includes(id)) });
        }
    }
    /** One look at the hosts and instances, and the deep check when it is due */
    async tick() {
        if (this.ticking || this.stopped) {
            return;
        }
        this.ticking = true;
        try {
            const now = Date.now();
            if (now - this.objectsAt >= this.timing.objects) {
                this.objectsAt = now;
                await this.readObjects();
                await this.readNotifications();
            }
            await this.readLive(now);
            await this.publish();
            this.startAudit(now);
        }
        catch (error) {
            this.adapter.log.debug(`Cannot watch the system health: ${String(error)}`);
        }
        finally {
            this.ticking = false;
        }
    }
    async readObjects() {
        const range = (prefix) => ({
            startkey: prefix,
            endkey: `${prefix}香`,
        });
        const [instances, adapters, hosts] = await Promise.all([
            this.adapter.getObjectViewAsync('system', 'instance', range('system.adapter.')),
            this.adapter.getObjectViewAsync('system', 'adapter', range('system.adapter.')),
            this.adapter.getObjectViewAsync('system', 'host', range('system.host.')),
        ]);
        const instanceObjects = rowsOf(instances);
        const adapterObjects = rowsOf(adapters);
        this.hosts = Object.keys(rowsOf(hosts)).sort();
        this.inspections.clear();
        for (const host of this.hosts) {
            this.inspections.set(host, (0, checks_1.inspectInstances)(host, instanceObjects, adapterObjects));
        }
        this.daemonHosts = new Set(this.hosts.filter(host => this.inspections.get(host)?.daemons.length));
        for (const host of [...this.notes.keys()]) {
            if (!this.hosts.includes(host)) {
                this.notes.delete(host);
            }
        }
        const admins = Object.entries(instanceObjects)
            .filter(([id, obj]) => /^system\.adapter\.admin\.\d+$/.test(id) && obj.common?.enabled && !obj.native?.disableHealth)
            .map(([id]) => Number(id.split('.').pop()))
            .sort((a, b) => a - b);
        this.notifies = `admin.${admins[0]}` === this.adapter.namespace;
    }
    /** The system notifications of the hosts that are alive */
    async readNotifications() {
        const alive = await readStates(this.adapter, this.hosts.map(host => `${host}.alive`));
        await Promise.all(this.hosts.map(async (host) => {
            if (!alive[`${host}.alive`]?.val) {
                this.notes.delete(host);
                return;
            }
            const answer = await new Promise(resolve => {
                const timer = setTimeout(() => resolve(null), this.timing.hostTimeout);
                this.adapter.sendToHost(host, 'getNotifications', {}, result => {
                    clearTimeout(timer);
                    resolve(result?.result ||
                        null);
                });
            });
            if (answer) {
                this.notes.set(host, (0, checks_1.notificationIssues)(host, answer));
            }
        }));
    }
    /**
     * The settings of the databases of a host (`iobroker.json`), only for the deep check: passwords in it are not kept
     *
     * @param host name of the host without `system.host.`
     */
    readBaseSettings(host) {
        return new Promise(resolve => {
            const timer = setTimeout(() => resolve(null), this.timing.hostTimeout);
            this.adapter.sendToHost(`system.host.${host}`, 'readBaseSettings', null, result => {
                clearTimeout(timer);
                const config = result?.config;
                // of the password only whether there is one
                const db = (settings) => settings && {
                    type: settings.type,
                    host: settings.host,
                    port: settings.port,
                    options: { auth_pass: !!settings.options?.auth_pass },
                };
                resolve(config
                    ? {
                        objects: db(config.objects),
                        states: db(config.states),
                        multihostService: { enabled: !!config.multihostService?.enabled },
                    }
                    : null);
            });
        });
    }
    /**
     * The names of the adapters installed on a host, without js-controller
     *
     * @param host name of the host without `system.host.`
     */
    readInstalled(host) {
        return new Promise(resolve => {
            const timer = setTimeout(() => resolve(null), this.timing.installedTimeout);
            this.adapter.sendToHost(`system.host.${host}`, 'getInstalled', null, result => {
                clearTimeout(timer);
                if (!result || typeof result !== 'object' || 'error' in result) {
                    resolve(null);
                    return;
                }
                // the answer also has `hosts`, the versions of all hosts
                const adapters = Object.entries(result)
                    .filter(([name, info]) => {
                    const adapter = info;
                    return name !== 'hosts' && typeof adapter?.version === 'string' && !adapter.controller;
                })
                    .map(([name]) => name);
                resolve(adapters.sort());
            });
        });
    }
    /** The states of the hosts and instances, and the button `health.check` */
    async readLive(now) {
        const button = `${this.adapter.namespace}.${CHECK}`;
        const ids = this.hosts.flatMap(host => (0, checks_1.stateIds)(host, this.inspections.get(host)?.daemons || []));
        const states = await readStates(this.adapter, [...ids, button]);
        const pressed = states[button];
        if (pressed?.val && !pressed.ack) {
            await this.adapter.setStateAsync(CHECK, false, true);
            this.check().catch(() => {
                // reported in the log
            });
        }
        const values = new Map();
        for (const [id, state] of Object.entries(states)) {
            if (state) {
                values.set(id, state);
            }
        }
        const live = { issues: [], incomplete: false, pending: false, startingUntil: 0 };
        for (const host of this.hosts) {
            const inspection = this.inspections.get(host);
            const report = (0, checks_1.withNotifications)((0, checks_1.checkHealth)(host, inspection.daemons, values, now, inspection.modeIssues), this.notes.get(host) || []);
            live.issues.push(...report.issues);
            live.incomplete ||= report.incomplete;
            live.pending ||= !!report.retryAt && !report.startingUntil;
            live.startingUntil = Math.max(live.startingUntil, report.startingUntil || 0);
        }
        this.live = live;
    }
    /** The deep check when it is due: not while a host starts, its devices may not be reachable yet */
    startAudit(now) {
        if (!this.settings.every || this.auditing || this.live.startingUntil) {
            return;
        }
        const due = Math.max(this.startedAt + this.timing.firstAudit, this.lastCheck + this.settings.every * 60_000, this.failedAt ? this.failedAt + this.timing.retry : 0);
        if (now >= due) {
            this.check().catch(() => {
                // reported in the log, tried again later
            });
        }
    }
    /** Write the states when something changed, and notify new errors */
    async publish() {
        if (this.stopped) {
            return;
        }
        const report = (0, report_1.buildReport)(this.live, this.audit, this.settings, this.daemonHosts);
        this.report = report;
        const text = JSON.stringify(report);
        if (text !== this.written) {
            this.written = text;
            await Promise.all([
                this.adapter.setStateAsync(REPORT, text, true),
                this.adapter.setStateChangedAsync(`${exports.HEALTH_CHANNEL}.problems`, report.problems, true),
                this.adapter.setStateChangedAsync(`${exports.HEALTH_CHANNEL}.errors`, report.errors, true),
                this.adapter.setStateChangedAsync(`${exports.HEALTH_CHANNEL}.warnings`, report.warnings, true),
                this.adapter.setStateChangedAsync(`${exports.HEALTH_CHANNEL}.score`, report.score, true),
                this.adapter.setStateChangedAsync(`${exports.HEALTH_CHANNEL}.lastCheck`, report.checkedAt || null, true),
            ]);
        }
        await this.notify(report);
    }
    /**
     * A notification for the errors that are new: those of the deep check at once, those of the hosts and instances
     * when they lasted `notifyAfter`. An error that went away is notified again when it comes back.
     */
    async notify(report) {
        const now = Date.now();
        const fresh = [];
        const issues = new Set();
        for (const issue of report.issues) {
            if (issue.severity !== 'error' || NOT_NOTIFIED.includes(issue.kind)) {
                continue;
            }
            issues.add(issue.id);
            const since = this.firstSeen.get(issue.id) ?? now;
            this.firstSeen.set(issue.id, since);
            if (now - since >= this.timing.notifyAfter && !this.notifiedIssues.has(issue.id)) {
                fresh.push({ id: issue.id, check: issue.kind, subject: issue.subject });
                this.notifiedIssues.add(issue.id);
            }
        }
        forget(this.firstSeen, issues);
        forget(this.notifiedIssues, issues);
        // without a deep check since the start of admin, its errors are not known yet
        if (this.audit) {
            const findings = new Set();
            for (const finding of report.findings) {
                if (finding.severity === 'error') {
                    findings.add(finding.id);
                    if (!this.notifiedFindings.has(finding.id)) {
                        fresh.push({
                            id: finding.id,
                            check: finding.check,
                            subject: finding.subject,
                            title: finding.title,
                        });
                        this.notifiedFindings.add(finding.id);
                    }
                }
            }
            forget(this.notifiedFindings, findings);
        }
        if (!fresh.length || !this.notifies || !this.settings.notify) {
            return;
        }
        const text = (0, report_1.notificationText)(fresh, this.audit?.names || {}, this.options.language(), this.options.translate);
        try {
            await this.adapter.registerNotification('admin', 'systemHealth', text);
        }
        catch (error) {
            this.adapter.log.warn(`Cannot notify the system health: ${String(error)}`);
        }
    }
}
exports.HealthMonitor = HealthMonitor;
/** Remove what is not in `keep` */
function forget(list, keep) {
    for (const id of [...list.keys()]) {
        if (!keep.has(id)) {
            list.delete(id);
        }
    }
}
//# sourceMappingURL=monitor.js.map