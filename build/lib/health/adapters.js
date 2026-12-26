"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ADAPTER_CHECK_PREFIX = exports.MAX_ADAPTER_FINDINGS = exports.ADAPTER_HEALTH_TIMEOUT_MS = void 0;
exports.readAdapterFindings = readAdapterFindings;
exports.collectAdapterHealth = collectAdapterHealth;
/**
 * What adapters report about themselves: what only the adapter knows, e.g. that its license expires, that a token
 * is no longer accepted or that a script was stopped because of errors.
 *
 * During the deep check every running instance with `common.supportedMessages.health` is asked with the message
 * `getHealth` (`{ lang }`). It answers with a list of findings, see {@link AdapterHealthFinding}: what is wrong right
 * now, not what happened. A finding that is no longer reported is gone, so the adapter does not need to clear it.
 * The answer is checked here: the system health trusts no adapter with more than a few findings, nor with texts that
 * are too long.
 */
const audit_1 = require("./audit");
/** How long an instance has to answer */
exports.ADAPTER_HEALTH_TIMEOUT_MS = 10_000;
/** At most this many findings of one instance are taken: the score must not depend on how many an adapter reports */
exports.MAX_ADAPTER_FINDINGS = 20;
/** Texts are cut here */
const MAX_TITLE = 120;
const MAX_MESSAGE = 500;
/** The prefix of the setting that switches off the findings of an adapter: `adapter:iot` */
exports.ADAPTER_CHECK_PREFIX = 'adapter:';
const SEVERITIES = ['error', 'warning', 'info'];
function cut(text, max) {
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
/** A text in one or all languages, cut; `null` if it is none */
function readText(value, max) {
    if (typeof value === 'string') {
        return value.trim() ? cut(value.trim(), max) : null;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        const result = {};
        for (const [lang, text] of Object.entries(value)) {
            if (/^[a-z]{2}(-[a-z]{2})?$/.test(lang) && typeof text === 'string' && text.trim()) {
                result[lang] = cut(text.trim(), max);
            }
        }
        return Object.keys(result).length ? result : null;
    }
    return null;
}
/**
 * The findings of one instance, as the system health keeps them. What is not a finding is left out.
 *
 * @param instance the instance, e.g. `iot.0`
 * @param icon the icon of the adapter, a path below admin
 * @param answer what the instance answered: a list of findings, or `{ findings: [...] }`
 */
function readAdapterFindings(instance, icon, answer) {
    const list = Array.isArray(answer) ? answer : answer?.findings;
    if (!Array.isArray(list)) {
        return [];
    }
    const adapter = instance.replace(/\.\d+$/, '');
    const findings = [];
    const seen = new Set();
    for (const entry of list) {
        if (findings.length >= exports.MAX_ADAPTER_FINDINGS) {
            break;
        }
        if (!entry || typeof entry !== 'object' || typeof entry.check !== 'string') {
            continue;
        }
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(entry.check)) {
            continue;
        }
        const title = readText(entry.title, MAX_TITLE);
        const message = readText(entry.message, MAX_MESSAGE);
        if (!title || !message) {
            continue;
        }
        const subject = typeof entry.subject === 'string' && entry.subject.trim() ? cut(entry.subject.trim(), 200) : instance;
        const id = `${exports.ADAPTER_CHECK_PREFIX}${instance}/${entry.check}/${subject}`;
        if (seen.has(id)) {
            continue;
        }
        seen.add(id);
        const link = typeof entry.link === 'string' && /^(#|https?:\/\/|%\w+%:\/\/)/.test(entry.link)
            ? entry.link
            : `#tab-instances/config/system.adapter.${instance}`;
        findings.push({
            id,
            // the same kind of two instances of one adapter is shown together
            check: `${adapter}:${entry.check}`,
            lens: audit_1.LENSES.includes(entry.lens) ? entry.lens : 'config',
            severity: SEVERITIES.includes(entry.severity) ? entry.severity : 'warning',
            subject,
            link,
            instance,
            title,
            message,
            icon,
        });
    }
    return findings;
}
/**
 * Asks one instance, never fails: a timeout or an error is told in the result
 *
 * @param adapter this admin instance
 * @param instance e.g. `iot.0`
 * @param lang the language of the system: an adapter that answers in one language only uses it
 */
function askInstance(adapter, instance, lang) {
    return new Promise(resolve => {
        const timer = setTimeout(() => resolve({ timeout: true }), exports.ADAPTER_HEALTH_TIMEOUT_MS);
        try {
            adapter.sendTo(instance, 'getHealth', { lang }, (answer) => {
                clearTimeout(timer);
                const error = answer?.error;
                resolve(typeof error === 'string' && error ? { error } : { answer });
            });
        }
        catch (error) {
            clearTimeout(timer);
            resolve({ error: error instanceof Error ? error.message : String(error) });
        }
    });
}
/**
 * Asks every enabled instance that supports `getHealth`. Instances of the adapters in `off` (`adapter:<name>`) are
 * not asked.
 *
 * @param adapter this admin instance
 * @param lang the language of the system
 * @param off the checks that are switched off
 */
async function collectAdapterHealth(adapter, lang, off) {
    const view = await adapter.getObjectViewAsync('system', 'instance', {
        startkey: 'system.adapter.',
        endkey: 'system.adapter.香',
    });
    const sources = await Promise.all((view?.rows || [])
        .filter(row => {
        const common = row.value?.common;
        return !!common?.enabled && common.supportedMessages?.health === true;
    })
        .map(async (row) => {
        const common = row.value.common;
        const instance = row.id.replace(/^system\.adapter\./, '');
        const source = {
            instance,
            adapter: common.name,
            icon: common.icon ? `adapter/${common.name}/${common.icon}` : undefined,
            count: 0,
        };
        // listed anyway, so that it can be switched on again
        if (off.includes(`${exports.ADAPTER_CHECK_PREFIX}${common.name}`)) {
            return { source: { ...source, skipped: true }, findings: [] };
        }
        const alive = await adapter.getForeignStateAsync(`system.adapter.${instance}.alive`).catch(() => null);
        if (!alive?.val) {
            // the system health reports the instance itself
            return { source: { ...source, notRunning: true }, findings: [] };
        }
        const result = await askInstance(adapter, instance, lang);
        if (result.timeout || result.error) {
            return { source: { ...source, timeout: result.timeout, error: result.error }, findings: [] };
        }
        const answer = result.answer;
        const valid = Array.isArray(answer) || Array.isArray(answer?.findings);
        const findings = readAdapterFindings(instance, source.icon, answer);
        return {
            source: { ...source, count: findings.length, error: valid ? undefined : 'Not a list of findings' },
            findings,
        };
    }));
    return {
        findings: sources.flatMap(item => item.findings),
        sources: sources.map(item => item.source).sort((a, b) => a.instance.localeCompare(b.instance)),
    };
}
//# sourceMappingURL=adapters.js.map