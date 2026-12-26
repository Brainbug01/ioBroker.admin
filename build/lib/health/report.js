"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CHECK_TITLES = exports.UNTIL_BACK_CHECKS = exports.DEFAULT_SETTINGS = exports.DEFAULT_VOICE = exports.AUDIT_EVERY = void 0;
exports.readSettings = readSettings;
exports.changeSettings = changeSettings;
exports.releaseRecovered = releaseRecovered;
exports.untilBackInstance = untilBackInstance;
exports.recoveryJudge = recoveryJudge;
exports.activeIssues = activeIssues;
exports.exceptionTest = exceptionTest;
exports.issuesWithoutExceptions = issuesWithoutExceptions;
exports.applyExceptions = applyExceptions;
exports.activeFindings = activeFindings;
exports.buildReport = buildReport;
exports.notificationText = notificationText;
/**
 * What the system health reports: the settings that an administrator made, which findings count, the score, and the
 * texts of the notification. Pure functions, so they can be tested without a database.
 */
const adapters_1 = require("./adapters");
const audit_1 = require("./audit");
/** The choices for the minutes between two deep checks */
exports.AUDIT_EVERY = [0, 15, 30, 60, 180, 360, 1440];
exports.DEFAULT_VOICE = {
    brain: 'admin',
    stt: 'browser',
    sttModel: '',
    port: 8444,
    summary: true,
};
exports.DEFAULT_SETTINGS = {
    every: 60,
    checksOff: [],
    ignored: [],
    untilBack: [],
    exceptions: [],
    notify: true,
    voice: exports.DEFAULT_VOICE,
};
const BRAIN = /^(admin|assistant\.\d+|pi-agent\.\d+)$/;
const STT = /^(browser|ai|assistant\.\d+)$/;
/** The settings of the voice from `native`, with the defaults for what is missing or wrong */
function readVoice(saved) {
    const voice = (saved && typeof saved === 'object' ? saved : {});
    const port = Number(voice.port);
    return {
        brain: typeof voice.brain === 'string' && BRAIN.test(voice.brain) ? voice.brain : exports.DEFAULT_VOICE.brain,
        stt: typeof voice.stt === 'string' && STT.test(voice.stt) ? voice.stt : exports.DEFAULT_VOICE.stt,
        sttModel: typeof voice.sttModel === 'string' ? voice.sttModel.trim().slice(0, 100) : '',
        port: Number.isInteger(port) && port > 0 && port < 65536 ? port : exports.DEFAULT_VOICE.port,
        summary: voice.summary !== false,
    };
}
/** At most this many findings are kept as "don't report again": the oldest go first */
const MAX_IGNORED = 5000;
/** At most this many exceptions */
const MAX_EXCEPTIONS = 500;
function strings(value) {
    return Array.isArray(value)
        ? [...new Set(value.filter((item) => typeof item === 'string' && !!item))]
        : [];
}
/** The settings from `native` of the object, with the defaults for what is missing or wrong */
function readSettings(native) {
    const saved = (native && typeof native === 'object' ? native : {});
    return {
        every: typeof saved.every === 'number' && exports.AUDIT_EVERY.includes(saved.every) ? saved.every : exports.DEFAULT_SETTINGS.every,
        checksOff: strings(saved.checksOff),
        ignored: strings(saved.ignored).slice(-MAX_IGNORED),
        untilBack: strings(saved.untilBack).slice(-MAX_IGNORED),
        exceptions: strings(Array.isArray(saved.exceptions)
            ? saved.exceptions.map(item => (typeof item === 'string' ? item.trim() : item))
            : []).slice(0, MAX_EXCEPTIONS),
        notify: saved.notify !== false,
        voice: readVoice(saved.voice),
    };
}
function changeSettings(settings, change) {
    const report = strings(change.report);
    const ignore = strings(change.ignore);
    const untilBack = strings(change.untilBack);
    // only what waits for its device: a finding that is not reported for good stays so
    const back = strings(change.back).filter(id => settings.untilBack.includes(id));
    const changed = [...report, ...ignore, ...untilBack, ...back];
    return readSettings({
        every: change.every ?? settings.every,
        notify: change.notify ?? settings.notify,
        checksOff: change.checksOff ?? settings.checksOff,
        ignored: [...settings.ignored.filter(id => !changed.includes(id)), ...ignore, ...untilBack],
        untilBack: [...settings.untilBack.filter(id => !changed.includes(id)), ...untilBack],
        exceptions: change.exceptions ?? settings.exceptions,
        voice: { ...settings.voice, ...(change.voice && typeof change.voice === 'object' ? change.voice : {}) },
    });
}
/** The checks whose findings can wait until the device is reachable again */
exports.UNTIL_BACK_CHECKS = ['unreachable', 'silent'];
/**
 * The findings that waited until their device is reachable again and are not in the deep check any more: they are
 * reported again from now on. A finding is released only if `canJudge` tells that its absence means something, e.g.
 * that the instance of the device runs.
 *
 * @param settings the settings
 * @param findings all findings of the deep check that just finished
 * @param canJudge whether the absence of the finding with this ID tells that the device is back
 * @returns the new settings, or null if nothing changed
 */
function releaseRecovered(settings, findings, canJudge) {
    const found = new Set(findings.map(finding => finding.id));
    const back = settings.untilBack.filter(id => !found.has(id) && canJudge(id));
    return back.length ? changeSettings(settings, { back }) : null;
}
/** The instance of the device of a finding that can wait until the device is back, e.g. `zigbee.0`, or null */
function untilBackInstance(id) {
    const slash = id.indexOf('/');
    if (slash < 0 || !exports.UNTIL_BACK_CHECKS.includes(id.slice(0, slash))) {
        return null;
    }
    return /^[^.]+\.\d+(?=\.)/.exec(id.slice(slash + 1))?.[0] || null;
}
/**
 * Whether the absence of a finding tells that its device is back, for {@link releaseRecovered}: the instance of the
 * device runs and is connected, no host is starting, the check ran and the device is not an exception
 *
 * @param settings the settings
 * @param skipped the checks that the deep check skipped
 * @param startingUntil until when a host is starting, 0 if none is
 * @param running the instances that are enabled, alive and not disconnected from their devices
 */
function recoveryJudge(settings, skipped, startingUntil, running) {
    const excepted = exceptionTest(settings.exceptions);
    return id => {
        const instance = untilBackInstance(id);
        const check = id.slice(0, id.indexOf('/'));
        const device = id.slice(id.indexOf('/') + 1);
        return (!startingUntil &&
            !!instance &&
            running.has(instance) &&
            !skipped.includes(check) &&
            !settings.checksOff.includes(check) &&
            !excepted(device) &&
            !excepted(instance));
    };
}
/** The issues that count: a host that is offline cannot be switched off, without it nothing else can be checked */
function activeIssues(issues, settings) {
    return issuesWithoutExceptions(issues, settings.exceptions).filter(issue => (issue.kind === 'offline' || !settings.checksOff.includes(issue.kind)) &&
        !settings.ignored.includes(issue.id));
}
/** Whether an ID is one of the exceptions: the ID itself with everything below it, or a pattern with `*` and `?` */
function exceptionTest(exceptions) {
    const tests = exceptions.map((exception) => {
        if (/[*?]/.test(exception)) {
            const regex = new RegExp(`^${exception
                .replace(/[.+^${}()|[\]\\]/g, '\\$&')
                .replace(/\*/g, '.*')
                .replace(/\?/g, '.')}$`);
            return id => regex.test(id);
        }
        return id => id === exception || id.startsWith(`${exception}.`);
    });
    return id => tests.some(test => test(id));
}
/** The kinds of the live issues that are about an instance: their subject is its ID, e.g. `shelly.0` */
const INSTANCE_ISSUES = ['stopped', 'controller', 'device', 'mode'];
/** The live issues without those about an instance that is an exception, e.g. `shelly.0` or `shelly.*` */
function issuesWithoutExceptions(issues, exceptions) {
    if (!exceptions.length) {
        return issues;
    }
    const excepted = exceptionTest(exceptions);
    return issues.filter(issue => !INSTANCE_ISSUES.includes(issue.kind) || !excepted(issue.subject));
}
/** The repair of a finding without the exceptions: nothing that is excepted is deleted, also not with its parent */
function fixWithout(fix, ids, excepted, removed) {
    const keeps = (id) => !excepted(id) && !removed.some(other => other.startsWith(`${id}.`));
    switch (fix?.type) {
        case 'delete': {
            const remaining = fix.ids.every(keeps) ? fix.ids : ids.filter(keeps);
            return remaining.length ? { type: 'delete', ids: remaining } : undefined;
        }
        case 'enumMembers':
        case 'sceneMembers': {
            const remove = fix.remove.filter(id => !excepted(id));
            return remove.length ? { ...fix, remove } : undefined;
        }
        case 'customs':
        case 'deleteStates': {
            const remaining = fix.ids.filter(id => !excepted(id));
            return remaining.length ? { ...fix, ids: remaining } : undefined;
        }
        default:
            return fix;
    }
}
/**
 * The findings without the exceptions: a finding about one of them is left out, and so are the excepted IDs of a
 * finding, also from its count and its repair. An instance that is an exception hides also the findings that it
 * reported itself and the objects that its scripts or views use, but that do not exist
 */
function applyExceptions(findings, exceptions) {
    if (!exceptions.length) {
        return findings;
    }
    const excepted = exceptionTest(exceptions);
    const result = [];
    for (const finding of findings) {
        if (excepted(finding.subject) ||
            (finding.instance && excepted(finding.instance)) ||
            // the instance that runs the script or shows the view
            (finding.check === 'missingUsage' && finding.value && excepted(finding.value))) {
            continue;
        }
        const ids = finding.ids?.filter(id => !excepted(id));
        if (!ids || !finding.ids || ids.length === finding.ids.length) {
            result.push(finding);
            continue;
        }
        if (!ids.length) {
            continue;
        }
        const count = String(finding.ids.length);
        const value = finding.value === count || finding.value?.startsWith(`${count}|`)
            ? `${ids.length}${finding.value.slice(count.length)}`
            : finding.value;
        const removed = finding.ids.filter(excepted);
        result.push({ ...finding, ids, value, fix: fixWithout(finding.fix, ids, excepted, removed) });
    }
    return result;
}
/** The findings that count: while a host starts, its devices may not be reachable yet */
function activeFindings(findings, settings, starting) {
    return applyExceptions(findings, settings.exceptions).filter(finding => !settings.checksOff.includes(finding.check) &&
        // an adapter switched off after the deep check
        !(finding.instance &&
            settings.checksOff.includes(`${adapters_1.ADAPTER_CHECK_PREFIX}${finding.instance.replace(/\.\d+$/, '')}`)) &&
        !settings.ignored.includes(finding.id) &&
        !(starting && finding.check === 'unreachable'));
}
/**
 * The score and the numbers of what counts. An offline host keeps the score below 20 if instances should run on it:
 * a host object that was left behind is an error, but no reason for that.
 */
function buildReport(live, audit, settings, daemons) {
    const issues = activeIssues(live.issues, settings);
    const findings = activeFindings(audit?.findings || [], settings, !!live.startingUntil);
    const all = [
        ...issues.map((issue) => ({
            check: issue.kind,
            lens: 'running',
            severity: issue.severity,
        })),
        ...findings,
    ];
    const offline = issues.some(issue => issue.kind === 'offline' && daemons.has(issue.host));
    const health = (0, audit_1.score)(all, offline);
    const gains = {};
    for (const check of new Set(all.map(item => item.check))) {
        const rest = all.filter(item => item.check !== check);
        const gain = (0, audit_1.score)(rest, check !== 'offline' && offline).total - health.total;
        if (gain > 0) {
            gains[check] = gain;
        }
    }
    const errors = all.filter(item => item.severity === 'error').length;
    const warnings = all.filter(item => item.severity === 'warning').length;
    return {
        checkedAt: audit?.checkedAt || 0,
        score: health.total,
        lenses: health.lenses,
        gains,
        problems: errors + warnings,
        errors,
        warnings,
        startingUntil: live.startingUntil,
        settled: !live.incomplete && !live.pending,
        issues,
        findings: findings.map(({ id, check, lens, severity, subject, value, instance, title, message, icon, link }) => 
        // only an adapter knows the texts of its findings: without them, they could not be shown after a restart
        instance
            ? { id, check, lens, severity, subject, value, instance, title, message, icon, link }
            : { id, check, lens, severity, subject, value }),
    };
}
/** The title of every kind of finding, in English: the key of its translation */
exports.CHECK_TITLES = {
    offline: 'Hosts that are offline',
    stopped: 'Enabled instances that are not running',
    controller: 'Instances without a connection to the controller',
    device: 'Instances without a connection to their device or service',
    mode: 'Instances with an unsupported mode',
    debugLog: 'Instances that log at level debug',
    notification: 'System notifications of the host',
    aliasNoTarget: 'Aliases without a target',
    aliasMissingTarget: 'Aliases that point to objects that do not exist',
    missingUsage: 'Scripts and views that use objects that do not exist',
    sceneMissingMember: 'Scenes with objects that do not exist',
    instanceNoAdapter: 'Instances whose adapter is not installed',
    instanceUnknownHost: 'Instances on a host that does not exist',
    scriptUnknownEngine: 'Scripts in a javascript instance that does not exist',
    portConflict: 'Servers on the same port',
    invalidIds: 'IDs with characters that are not allowed',
    stateWithChildren: 'Data points with objects below them',
    unreachable: 'Devices that cannot be reached',
    lowBattery: 'Almost empty batteries',
    silent: 'Sensors that have not reported for more than a day',
    unconfirmed: 'Commands that the device has not confirmed',
    weakSignal: 'Devices with a weak radio signal',
    unusedState: 'Own data points that nothing uses',
    bigValue: 'Data points with very big values',
    plainSecret: 'Passwords and keys in plain text in data points',
    noAuth: 'Access in the network without a password',
    nodeOld: 'Node.js without security updates',
    certificateExpiring: 'Certificates that end soon',
    certificateExpired: 'Certificates that have ended',
    noHttps: 'Logins without HTTPS',
    databaseOpen: 'Databases open in the network',
    defaultPassword: 'The default password of the user admin',
    noBackup: 'No backup',
    oldBackup: 'Old backup',
    failedBackup: 'Failed backup',
    enumMissingMember: 'Enums with objects that do not exist',
    enumEmpty: 'Empty rooms and functions',
    orphanObjects: 'Objects of deleted instances',
    customMissingInstance: 'Settings of deleted instances in objects',
    namespaceNoAdapter: 'Objects of adapters that are not installed',
    adapterNoInstance: 'Adapters without an instance',
    missingParents: 'Missing folders and channels above objects',
    stateNoObject: 'States without an object',
    legacyInstanceState: 'Old values of js-controller on instances',
};
/**
 * The text of the notification about new errors: one line per error, with the kind and what it is about. The names
 * of the objects are in the language of the system.
 *
 * @param errors the new errors
 * @param names the names of the subjects that are objects
 * @param lang the language of the system
 * @param translate translates a title of `CHECK_TITLES` into the language of the system
 */
function notificationText(errors, names, lang, translate) {
    return errors
        .map(error => {
        const name = names[error.subject];
        const label = (typeof name === 'object' ? name[lang] || name.en : name) || error.subject;
        const title = typeof error.title === 'object'
            ? error.title[lang] || error.title.en || Object.values(error.title)[0]
            : error.title || translate(exports.CHECK_TITLES[error.check] || error.check);
        return `${title}: ${label}`;
    })
        .join('\n');
}
//# sourceMappingURL=report.js.map