"use strict";
/**
 * What js-controller and the instances tell right now: hosts that are offline, instances that do not run or have no
 * connection, and the system notifications of the hosts. Pure functions of what was read, so they can be tested without
 * a database; `monitor.ts` reads the states.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.START_MAX = exports.START_QUIET = exports.START_MIN = void 0;
exports.inspectInstances = inspectInstances;
exports.notificationIssues = notificationIssues;
exports.withNotifications = withNotifications;
exports.stateIds = stateIds;
exports.startingUntil = startingUntil;
exports.checkHealth = checkHealth;
/** Compare the installed adapter's supported modes before checking whether a process should be alive. */
function inspectInstances(host, objects, adapters) {
    const daemons = [];
    const modeIssues = [];
    for (const { _id, common, native } of Object.values(objects)) {
        if (!common?.enabled || `system.host.${common.host}` !== host || (common.webExtension && native?.webInstance)) {
            continue;
        }
        const id = _id.replace(/^system\.adapter\./, '');
        const adapter = adapters[_id.replace(/\.\d+$/, '')]?.common;
        // The global adapter object may describe a different version on another host.
        if (adapter?.mode &&
            common.mode &&
            (!adapter.version || !common.version || adapter.version === common.version) &&
            common.mode !== adapter.mode &&
            !adapter.availableModes?.includes(common.mode)) {
            modeIssues.push({
                id: `${host}/mode/${id}/${common.mode}/${adapter.mode}`,
                host,
                subject: id,
                kind: 'mode',
                severity: 'error',
                tab: 'tab-instances',
                actual: common.mode,
                expected: adapter.mode,
            });
        }
        else if (common.mode === 'daemon' && !common.onlyWWW) {
            daemons.push(id);
        }
    }
    return { daemons: daemons.sort(), modeIssues };
}
/**
 * The system notifications of js-controller for the host, e.g. low disk space: js-controller checks the disk
 * itself and shows the same problem in the hosts tab, so it is not checked a second time here.
 * The other scopes are counted by the bell of the app bar.
 */
function notificationIssues(host, result) {
    return Object.entries(result?.system?.categories || {})
        .filter(([, category]) => Object.values(category.instances || {}).some(instance => instance?.messages?.length))
        .map(([name, category]) => ({
        id: `${host}/notification/${name}`,
        host,
        subject: (typeof category.name === 'object' ? category.name.en : category.name) || name,
        title: category.name,
        kind: 'notification',
        severity: category.severity === 'alert' ? 'error' : 'info',
        tab: 'tab-hosts',
    }));
}
const ORDER = { error: 0, warning: 1, info: 2 };
/** Adds the notifications to the report of the states. An offline host explains everything, its notifications cannot be read. */
function withNotifications(report, notifications) {
    if (!report || !notifications.length || report.issues.some(issue => issue.kind === 'offline')) {
        return report;
    }
    return {
        ...report,
        issues: [...report.issues, ...notifications].sort((a, b) => ORDER[a.severity] - ORDER[b.severity]),
    };
}
function stateIds(host, instances) {
    return [
        `${host}.alive`,
        `${host}.uptime`,
        ...instances.flatMap(id => [
            `system.adapter.${id}.alive`,
            `system.adapter.${id}.connected`,
            `${id}.info.connection`,
        ]),
    ];
}
/** After a start of the host, its instances start one after another: at least this long nothing is judged */
exports.START_MIN = 2 * 60_000;
/** ... and until no instance started for this long ... */
exports.START_QUIET = 60_000;
/** ... but at most this long after the start of the host */
exports.START_MAX = 10 * 60_000;
/**
 * When the start of the host is over, or 0 if it is: otherwise a restart of js-controller would report every
 * instance that has not started yet. The start is when the host became alive, or what its uptime tells, whichever is
 * later: a host that restarts quickly may stay alive.
 */
function startingUntil(host, instances, states, now) {
    const alive = states.get(`${host}.alive`);
    const uptime = states.get(`${host}.uptime`);
    const startedAt = Math.min(now, Math.max(alive?.val === true ? alive.lc || 0 : 0, typeof uptime?.val === 'number' && uptime.lc ? uptime.lc - uptime.val * 1000 : 0));
    if (startedAt <= 0 || now - startedAt >= exports.START_MAX) {
        return 0;
    }
    let lastStart = 0;
    for (const id of instances) {
        const state = states.get(`system.adapter.${id}.alive`);
        if (state?.val === true && (state.lc || 0) >= startedAt) {
            lastStart = Math.max(lastStart, Math.min(state.lc || 0, now));
        }
    }
    const until = Math.min(startedAt + exports.START_MAX, Math.max(startedAt + exports.START_MIN, lastStart + exports.START_QUIET));
    return until > now ? until : 0;
}
/** A missing optional connection indicator is normal. Only an explicit false signals a failure. */
function checkHealth(host, instances, states, now, modeIssues = []) {
    const issues = [];
    const report = { issues, incomplete: false };
    const hostName = host.replace(/^system\.host\./, '');
    const hostAlive = states.get(`${host}.alive`)?.val;
    function add(kind, subject, severity) {
        const tab = kind === 'offline' ? 'tab-hosts' : 'tab-instances';
        issues.push({ id: `${host}/${kind}/${subject}`, host, subject, kind, severity, tab });
    }
    // One offline host explains its instances. Their last values may already be stale.
    if (hostAlive === false) {
        add('offline', hostName, 'error');
        return report;
    }
    issues.push(...modeIssues);
    report.incomplete = hostAlive !== true;
    const starting = startingUntil(host, instances, states, now);
    if (starting) {
        // the configuration is reported at once, the processes when they had their time to start
        report.startingUntil = starting;
        report.retryAt = starting;
        return report;
    }
    for (const id of instances) {
        const alive = states.get(`system.adapter.${id}.alive`);
        const connected = states.get(`system.adapter.${id}.connected`);
        const device = states.get(`${id}.info.connection`);
        if (typeof alive?.val !== 'boolean' || (alive.val && typeof connected?.val !== 'boolean')) {
            report.incomplete = true;
            continue;
        }
        // Ignore the short disconnect during a normal restart. Recheck even without a new event.
        const failed = !alive.val
            ? alive
            : connected?.val === false
                ? connected
                : device?.val === false
                    ? device
                    : null;
        if (!failed) {
            continue;
        }
        const retryAt = Math.min(failed.lc || 0, now) + 30_000;
        if (retryAt > now) {
            report.retryAt = Math.min(report.retryAt ?? retryAt, retryAt);
        }
        else if (failed === alive) {
            add('stopped', id, 'error');
        }
        else {
            add(failed === connected ? 'controller' : 'device', id, 'warning');
        }
    }
    issues.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
    return report;
}
//# sourceMappingURL=checks.js.map