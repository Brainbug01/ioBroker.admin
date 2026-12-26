"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
exports.STATE_USAGES_FEATURE = exports.STATE_USAGES_HOST_TIMEOUT_MS = exports.STATE_USAGES_TIMEOUT_MS = exports.SYSTEM_SOURCE = void 0;
exports.getSystemUsages = getSystemUsages;
exports.normalizeStateUsagesAnswer = normalizeStateUsagesAnswer;
exports.collectStateUsages = collectStateUsages;
exports.isAdministrator = isAdministrator;
/**
 * Where states and objects are used: in scripts, views, scenes, ... ("used in" of the objects tab).
 *
 * Every running instance with `common.supportedMessages.stateUsages` is asked with the message `getStateUsages`:
 * only the adapter knows how it stores its configuration. An instance with `common.stateUsagesCollector` is asked
 * through the js-controller of its host instead, when it does not run (or has no process at all, like flow): the
 * host starts that file of the adapter, which reads the configuration. What the objects themselves tell - aliases,
 * enums and the custom settings of history, sql, ... - admin adds here.
 */
const semver = __importStar(require("semver"));
/** The source of the aliases and enums, which belong to no instance */
exports.SYSTEM_SOURCE = 'system';
/** How long an instance has to answer */
exports.STATE_USAGES_TIMEOUT_MS = 10_000;
/** How long a host has to answer for an instance: it starts the collector of the adapter first, at most two at a time */
exports.STATE_USAGES_HOST_TIMEOUT_MS = 25_000;
/** How long a host has to answer whether it supports a feature */
const FEATURE_CHECK_TIMEOUT_MS = 5_000;
/** The feature of the js-controller that runs `common.stateUsagesCollector` (host command `getStateUsages`) */
exports.STATE_USAGES_FEATURE = 'CONTROLLER_STATE_USAGES';
const ACCESS = ['read', 'write', 'trigger'];
/**
 * The text of a name in the language, `en` or the first one as fallback
 *
 * @param name name of an object
 * @param lang wanted language
 */
function getText(name, lang) {
    if (!name) {
        return '';
    }
    if (typeof name === 'string') {
        return name;
    }
    return name[lang] || name.en || Object.values(name).find(text => typeof text === 'string') || '';
}
/**
 * The usages that the objects tell: aliases (`system`), enums (`system`) and custom settings (the instance of the
 * setting, e.g. `history.0`).
 *
 * @param objects aliases, enums and custom settings
 * @param ids only the usages of these IDs, all if not set
 * @param lang language of the texts
 * @param translate translates a text of admin into the language
 */
function getSystemUsages(objects, ids, lang, translate) {
    const wanted = ids ? new Set(ids) : null;
    const isWanted = (id) => !!id && (!wanted || wanted.has(id));
    const result = {};
    const add = (source, usage) => {
        result[source] ||= [];
        result[source].push(usage);
    };
    for (const alias of objects.aliases) {
        const target = alias.common?.alias?.id;
        if (!target) {
            continue;
        }
        const name = getText(alias.common.name, lang);
        const where = [translate('Alias'), name && name !== alias._id ? `${name} (${alias._id})` : alias._id];
        const targets = typeof target === 'string'
            ? [{ id: target, access: ['read', 'write'] }]
            : target.read === target.write
                ? [{ id: target.read, access: ['read', 'write'] }]
                : [
                    { id: target.read, access: ['read'] },
                    { id: target.write, access: ['write'] },
                ];
        for (const { id, access } of targets) {
            if (typeof id === 'string' && isWanted(id)) {
                add(exports.SYSTEM_SOURCE, { id, access, where, objectId: alias._id });
            }
        }
    }
    const enumNames = {};
    for (const enumObj of objects.enums) {
        enumNames[enumObj._id] = getText(enumObj.common?.name, lang) || enumObj._id.split('.').pop() || enumObj._id;
    }
    for (const enumObj of objects.enums) {
        const members = enumObj.common?.members;
        if (!Array.isArray(members)) {
            continue;
        }
        // enum.rooms.kitchen belongs to the category enum.rooms
        const category = enumObj._id.split('.').slice(0, 2).join('.');
        const where = [enumNames[category] || category, enumNames[enumObj._id]];
        for (const id of members) {
            if (typeof id === 'string' && isWanted(id)) {
                add(exports.SYSTEM_SOURCE, { id, where, objectId: enumObj._id });
            }
        }
    }
    for (const [id, custom] of Object.entries(objects.customs)) {
        if (!isWanted(id) || !custom || typeof custom !== 'object') {
            continue;
        }
        for (const [instance, settings] of Object.entries(custom)) {
            if (!settings || typeof settings !== 'object') {
                continue;
            }
            add(instance, {
                id,
                access: ['read'],
                where: [translate('Custom settings')],
                objectId: id,
                link: `#tab-objects/customs/${encodeURIComponent(id)}`,
                active: settings.enabled !== false,
            });
        }
    }
    return result;
}
/**
 * Check the answer of an instance and keep only what has the documented form
 *
 * @param answer the answer of `getStateUsages`
 */
function normalizeStateUsagesAnswer(answer) {
    if (!answer || typeof answer !== 'object') {
        return { usages: [], error: 'No valid answer' };
    }
    const { usages, error } = answer;
    const result = { usages: [] };
    if (error) {
        result.error = typeof error === 'string' ? error : JSON.stringify(error);
    }
    if (!Array.isArray(usages)) {
        result.error ||= 'No valid answer';
        return result;
    }
    for (const item of usages) {
        if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id) {
            continue;
        }
        const usage = {
            id: item.id,
            where: Array.isArray(item.where) ? item.where.filter((text) => typeof text === 'string') : [],
        };
        if (item.pattern === true) {
            usage.pattern = true;
        }
        if (Array.isArray(item.access)) {
            const access = item.access.filter((a) => ACCESS.includes(a));
            if (access.length) {
                usage.access = access;
            }
        }
        if (typeof item.objectId === 'string' && item.objectId) {
            usage.objectId = item.objectId;
        }
        if (typeof item.link === 'string' && item.link) {
            usage.link = item.link;
        }
        if (item.active === false) {
            usage.active = false;
        }
        if (item.runtime === true) {
            usage.runtime = true;
        }
        result.usages.push(usage);
    }
    return result;
}
/**
 * Ask one instance for its usages
 *
 * @param adapter this admin instance
 * @param instance e.g. `javascript.0`
 * @param request IDs and language
 * @param request.ids only the usages of these IDs, all if not set
 * @param request.lang language of the texts
 * @param user the user on whose behalf it is asked
 */
function askInstance(adapter, instance, request, user) {
    return new Promise(resolve => {
        const timer = setTimeout(() => resolve({ usages: [], timeout: true }), exports.STATE_USAGES_TIMEOUT_MS);
        try {
            adapter.sendTo(instance, 'getStateUsages', request, (answer) => {
                clearTimeout(timer);
                resolve(normalizeStateUsagesAnswer(answer));
            }, user ? { user: user } : undefined);
        }
        catch (error) {
            clearTimeout(timer);
            resolve({ usages: [], error: error.message });
        }
    });
}
/**
 * Send a command to a host and wait for its answer, `null` after the timeout: a host that does not know a command
 * never answers
 *
 * @param adapter this admin instance
 * @param host name of the host without `system.host.`
 * @param command the host command
 * @param message its message
 * @param timeout how long to wait
 */
function requestHost(adapter, host, command, message, timeout) {
    return new Promise(resolve => {
        const timer = setTimeout(() => resolve(null), timeout);
        try {
            adapter.sendToHost(`system.host.${host}`, command, message, (answer) => {
                clearTimeout(timer);
                resolve(answer);
            });
        }
        catch {
            clearTimeout(timer);
            resolve(null);
        }
    });
}
/**
 * True if the host runs and its js-controller can run the collectors (`getStateUsages`)
 *
 * @param adapter this admin instance
 * @param host name of the host without `system.host.`
 */
async function hostRunsCollectors(adapter, host) {
    const [obj, alive] = await Promise.all([
        adapter.getForeignObjectAsync(`system.host.${host}`),
        adapter.getForeignStateAsync(`system.host.${host}.alive`),
    ]);
    if (obj?.type !== 'host' || !alive?.val) {
        return false;
    }
    // only a js-controller from 7.2.0 on answers `checkFeatureSupported`
    const version = semver.coerce(obj.common.installedVersion);
    if (!version || semver.lt(version, '7.2.0')) {
        return false;
    }
    const answer = (await requestHost(adapter, host, 'checkFeatureSupported', exports.STATE_USAGES_FEATURE, FEATURE_CHECK_TIMEOUT_MS));
    return answer?.result === true;
}
/**
 * Ask the js-controller of a host for the usages of an instance: it runs the collector of the adapter
 *
 * @param adapter this admin instance
 * @param host name of the host of the instance
 * @param instance e.g. `flow.0`
 * @param request IDs and language
 * @param request.ids only the usages of these IDs, all if not set
 * @param request.lang language of the texts
 */
async function askHost(adapter, host, instance, request) {
    const answer = await requestHost(adapter, host, 'getStateUsages', { ...request, instance }, exports.STATE_USAGES_HOST_TIMEOUT_MS);
    return answer === null ? { usages: [], timeout: true } : normalizeStateUsagesAnswer(answer);
}
/**
 * Read the aliases, enums and custom settings
 *
 * @param adapter this admin instance
 */
async function readSystemObjects(adapter) {
    const [aliases, enums, customs] = await Promise.all([
        adapter.getObjectViewAsync('system', 'state', { startkey: 'alias.', endkey: 'alias.\u9999' }),
        adapter.getObjectViewAsync('system', 'enum', { startkey: 'enum.', endkey: 'enum.\u9999' }),
        adapter.getObjectViewAsync('system', 'custom', {}),
    ]);
    const result = { aliases: [], enums: [], customs: {} };
    aliases?.rows.forEach(row => row.value && result.aliases.push(row.value));
    enums?.rows.forEach(row => row.value && result.enums.push(row.value));
    customs?.rows.forEach(row => {
        if (row.value) {
            result.customs[row.id] = row.value;
        }
    });
    return result;
}
/**
 * Collect the usages from all instances that support `getStateUsages` (themselves, or through the collector that
 * their host runs) and from the objects
 *
 * @param adapter this admin instance
 * @param request what to collect
 * @param request.ids only the usages of these IDs, all if not set
 * @param request.lang language of the texts
 * @param request.user the user on whose behalf the instances are asked
 * @param translate translates a text of admin into the language
 */
async function collectStateUsages(adapter, request, translate) {
    const instances = await adapter.getObjectViewAsync('system', 'instance', {
        startkey: 'system.adapter.',
        endkey: 'system.adapter.\u9999',
    });
    const supporting = [];
    for (const row of instances?.rows || []) {
        // `stateUsages` and `stateUsagesCollector` are in the types of newer js-controllers only
        const common = row.value?.common;
        const answers = common?.supportedMessages?.stateUsages === true;
        const collector = typeof common?.stateUsagesCollector === 'string' && !!common.stateUsagesCollector;
        if (answers || collector) {
            supporting.push({
                instance: row.id.replace(/^system\.adapter\./, ''),
                answers,
                host: collector && typeof common?.host === 'string' ? common.host : undefined,
            });
        }
    }
    // every host is asked only once whether it can run the collectors
    const hostChecks = new Map();
    const canRunCollector = (host) => {
        let check = hostChecks.get(host);
        if (!check) {
            check = hostRunsCollectors(adapter, host).catch(() => false);
            hostChecks.set(host, check);
        }
        return check;
    };
    const message = request.ids ? { ids: request.ids, lang: request.lang } : { lang: request.lang };
    const [answers, systemObjects] = await Promise.all([
        Promise.all(supporting.map(async ({ instance, answers, host }) => {
            if (answers) {
                const alive = await adapter.getForeignStateAsync(`system.adapter.${instance}.alive`);
                if (alive?.val) {
                    return [instance, await askInstance(adapter, instance, message, request.user)];
                }
            }
            if (host && (await canRunCollector(host))) {
                return [instance, await askHost(adapter, host, instance, message)];
            }
            return [instance, { usages: [], notRunning: true }];
        })),
        readSystemObjects(adapter),
    ]);
    const sources = Object.fromEntries(answers);
    const systemUsages = getSystemUsages(systemObjects, request.ids, request.lang, translate);
    for (const [source, usages] of Object.entries(systemUsages)) {
        if (sources[source]) {
            sources[source].usages.push(...usages);
        }
        else {
            sources[source] = { usages };
        }
    }
    return { sources, asked: supporting.map(item => item.instance) };
}
/**
 * True if the user is a member of the administrators
 *
 * @param adapter this admin instance
 * @param user ID of the user, `system.user.admin`
 */
async function isAdministrator(adapter, user) {
    const group = await adapter.getForeignObjectAsync('system.group.administrator');
    return !!group?.common?.members?.includes(user);
}
//# sourceMappingURL=stateUsages.js.map