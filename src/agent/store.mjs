/**
 * @file src/agent/store.mjs
 * @module agent/store
 * @purpose The memory of the panel: the dialogs of the past and the quick settings.
 *
 *   The panel of the agent is a conversation, and a conversation that is lost when the
 *   editor closes is a conversation that never happened. So the panel keeps two things
 *   in the **state of the extension** (`globalState` of the host):
 *
 *   - the **dialogs** of the past: the questions of the user and the answers of the
 *     agent, with the cards of the tools between them;
 *   - the **quick settings**: the model, the mode of the work and the scheme of the
 *     panel — the things the user picks often.
 *
 *   The state of the extension is the right place for it: it survives the restart of
 *   the editor, it is per machine and not per project, and it is written by the host of
 *   the editor — so it works on `vscode-remote:` as well as on the local machine.
 *
 *   The dialogs are kept **bounded**: the panel shows the last of them, and the state of
 *   the extension is not a place for a diary. The cap is the one of the panel, and the
 *   oldest dialogs go first.
 *
 * @depends none
 * @usedBy agent/index
 * @exports createStore, DIALOG_LIMIT, SETTINGS_KEY, DIALOGS_KEY
 * @ai.tags store, state, dialogs
 * @ai.hint pure
 */

/** How many dialogs are kept. */
export const DIALOG_LIMIT = 30;

/** The key of the quick settings in the state of the extension. */
export const SETTINGS_KEY = 'vext.agent.panel.quick';

/** The key of the dialogs in the state of the extension. */
export const DIALOGS_KEY = 'vext.agent.panel.dialogs';

/**
 * The quick settings of the panel.
 *
 * @typedef {{ model: string, completionModel: string, mode: string, theme: string }} QuickSettings
 */

/** The quick settings by default: the model of the house and the mode `auto`. */
export const DEFAULT_QUICK = Object.freeze({
    model: '',
    completionModel: '',
    mode: 'auto',
    theme: 'native',
    // The effort of the thinking of the run: empty means the setting of the house.
    effort: '',
});

/** The efforts the server knows (`reasoningEfforts` of its configuration). */
const EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

/**
 * The cleaner of the quick settings.
 *
 * The state of the extension is a file on the disk, and a file may be old or broken. So
 * every value is checked before it is used, and a broken one becomes the default.
 *
 * @param {unknown} value
 * @returns {QuickSettings}
 */
export function readQuick(value) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const text = (key) => {
        const item = source[key];
        return typeof item === 'string' ? item.trim() : '';
    };
    const mode = text('mode');
    const theme = text('theme');
    const effort = text('effort');
    return {
        model: text('model'),
        completionModel: text('completionModel'),
        mode: mode || DEFAULT_QUICK.mode,
        theme: theme || DEFAULT_QUICK.theme,
        effort: EFFORTS.has(effort) ? effort : '',
    };
}

/**
 * The cleaner of a dialog.
 *
 * A dialog is a list of the parts of it: the words of the user, the words of the agent,
 * the cards of the tools and the lines of the log. Only the parts that the panel knows
 * are kept, and the size of them is bounded — the state of the extension is not a place
 * for a diary.
 *
 * @param {unknown} value
 * @returns {object|null}
 */
export function readDialog(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }
    const id = typeof value.id === 'string' ? value.id : '';
    const title = typeof value.title === 'string' ? value.title : '';
    const at = typeof value.at === 'string' ? value.at : '';
    if (!id) {
        return null;
    }
    const parts = [];
    const list = Array.isArray(value.parts) ? value.parts : [];
    for (const part of list) {
        const clean = readPart(part);
        if (clean) {
            parts.push(clean);
        }
        if (parts.length >= 200) {
            break;
        }
    }
    return { id, title, at, parts };
}

/**
 * The cleaner of a row of a difference.
 *
 * A row of the short view is a line of a file with the mark of the change, and the parts
 * of the line that changed. The memory keeps the short view: the whole patch is heavy, and
 * the state of the extension is not a warehouse.
 *
 * @param {unknown} value
 * @returns {object|null}
 */
function readDiffRow(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }
    // Only the rows the panel knows are kept: a row of an unknown kind is not a row.
    if (value.kind !== 'add' && value.kind !== 'del' && value.kind !== 'ctx') {
        return null;
    }
    const kind = value.kind;
    const text = typeof value.text === 'string' ? value.text.slice(0, 600) : '';
    const oldNo = Number.isSafeInteger(value.oldNo) ? value.oldNo : null;
    const newNo = Number.isSafeInteger(value.newNo) ? value.newNo : null;
    const parts = Array.isArray(value.parts)
        ? value.parts
            .filter((part) => part && typeof part.text === 'string'
                && (part.kind === 'same' || part.kind === 'add' || part.kind === 'del'))
            .slice(0, 200)
            .map((part) => ({ kind: part.kind, text: part.text.slice(0, 300) }))
        : [];
    return parts.length ? { kind, oldNo, newNo, text, parts } : { kind, oldNo, newNo, text };
}

/**
 * The cleaner of a part of a dialog.
 *
 * @param {unknown} value
 * @returns {object|null}
 */
function readPart(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }
    const kind = typeof value.kind === 'string' ? value.kind : '';
    const text = typeof value.text === 'string' ? value.text.slice(0, 20000) : '';
    if (kind === 'user' || kind === 'agent') {
        return text ? { kind, text } : null;
    }
    if (kind === 'reasoning') {
        // The thinking of the model: it is kept, but short — the state of the extension is
        // not a place for a diary of every thought.
        const thought = typeof value.text === 'string' ? value.text.slice(0, 8000) : '';
        return thought ? { kind, text: thought } : null;
    }
    if (kind === 'plan') {
        // The plan and the progress of the run: the steps and their statuses, bounded.
        const source = value.plan && typeof value.plan === 'object' ? value.plan : null;
        if (!source) {
            return null;
        }
        const steps = [];
        for (const step of Array.isArray(source.steps) ? source.steps.slice(0, 40) : []) {
            if (!step || typeof step !== 'object') {
                continue;
            }
            const title = typeof step.title === 'string' ? step.title.slice(0, 400) : '';
            if (!title) {
                continue;
            }
            const status = ['pending', 'in_progress', 'done', 'failed', 'skipped'].includes(step.status) ? step.status : 'pending';
            steps.push({
                id: typeof step.id === 'string' ? step.id.slice(0, 60) : '',
                title,
                status,
                note: typeof step.note === 'string' ? step.note.slice(0, 400) : '',
            });
        }
        if (!steps.length) {
            return null;
        }
        return {
            kind: 'plan',
            plan: {
                order: source.order === 'graph' ? 'graph' : 'sequential',
                activeId: typeof source.activeId === 'string' ? source.activeId.slice(0, 60) : '',
                explanation: typeof source.explanation === 'string' ? source.explanation.slice(0, 800) : '',
                steps,
            },
        };
    }
    if (kind === 'line') {
        const level = typeof value.level === 'string' ? value.level : 'info';
        return text ? { kind, level, text } : null;
    }
    if (kind === 'tool') {
        const name = typeof value.name === 'string' ? value.name : '';
        const label = typeof value.label === 'string' ? value.label : '';
        const summary = typeof value.summary === 'string' ? value.summary : '';
        const ok = value.ok !== false;
        const changes = Array.isArray(value.changes)
            ? value.changes.filter((change) => change && typeof change.path === 'string').slice(0, 20)
            : [];
        if (!name) {
            return null;
        }
        return { kind, name, label, summary, ok, changes };
    }
    if (kind === 'write') {
        const path = typeof value.path === 'string' ? value.path.slice(0, 400) : '';
        if (!path) {
            return null;
        }
        const edits = Array.isArray(value.edits)
            ? value.edits
                .filter((edit) => edit && Number.isSafeInteger(edit.from) && Number.isSafeInteger(edit.to))
                .slice(0, 20)
                .map((edit) => ({ from: edit.from, to: edit.to }))
            : [];
        const state = typeof value.state === 'string' ? value.state.slice(0, 8000) : '';
        return {
            kind,
            callId: typeof value.callId === 'string' ? value.callId.slice(0, 80) : '',
            path,
            ok: value.ok !== false,
            bytes: Number.isSafeInteger(value.bytes) ? value.bytes : 0,
            mode: typeof value.mode === 'string' ? value.mode.slice(0, 20) : 'whole',
            error: typeof value.error === 'string' ? value.error.slice(0, 1000) : '',
            edits,
            state,
        };
    }
    if (kind === 'diff') {
        const path = typeof value.path === 'string' ? value.path.slice(0, 400) : '';
        const rows = Array.isArray(value.rows)
            ? value.rows.map(readDiffRow).filter(Boolean).slice(0, 40)
            : [];
        if (!path || !rows.length) {
            return null;
        }
        return {
            kind,
            id: typeof value.id === 'string' ? value.id.slice(0, 60) : '',
            path,
            op: typeof value.op === 'string' ? value.op.slice(0, 20) : 'edit',
            added: Number.isSafeInteger(value.added) ? value.added : 0,
            removed: Number.isSafeInteger(value.removed) ? value.removed : 0,
            rows,
            more: Number.isSafeInteger(value.more) ? value.more : 0,
            coarse: value.coarse === true,
            truncated: value.truncated === true,
        };
    }
    return null;
}

/**
 * The memory of the panel.
 *
 * The store is thin on purpose: the state of the extension is a key-value store, and
 * the store knows the keys of the panel and the shape of what it keeps.
 *
 * @param {{ get: Function, update: Function }} memento the state of the extension
 * @returns {{ quick: Function, saveQuick: Function, dialogs: Function, saveDialogs: Function, addDialog: Function, removeDialog: Function, clear: Function }}
 */
export function createStore(memento) {
    const read = (key, fallback) => {
        try {
            const value = memento?.get?.(key);
            return value === undefined ? fallback : value;
        } catch {
            return fallback;
        }
    };

    const write = (key, value) => {
        try {
            return memento?.update?.(key, value);
        } catch {
            return Promise.resolve(undefined);
        }
    };

    return {
        /**
         * The quick settings of the panel.
         *
         * @returns {QuickSettings}
         */
        quick() {
            return readQuick(read(SETTINGS_KEY, null));
        },

        /**
         * Save the quick settings.
         *
         * @param {QuickSettings} value
         * @returns {Promise<void>}
         */
        saveQuick(value) {
            return write(SETTINGS_KEY, readQuick(value));
        },

        /**
         * The dialogs of the past: the newest first.
         *
         * @returns {object[]}
         */
        dialogs() {
            const list = read(DIALOGS_KEY, []);
            const out = [];
            for (const item of Array.isArray(list) ? list : []) {
                const dialog = readDialog(item);
                if (dialog) {
                    out.push(dialog);
                }
                if (out.length >= DIALOG_LIMIT) {
                    break;
                }
            }
            return out;
        },

        /**
         * Save the dialogs.
         *
         * @param {object[]} list
         * @returns {Promise<void>}
         */
        saveDialogs(list) {
            const out = [];
            for (const item of Array.isArray(list) ? list : []) {
                const dialog = readDialog(item);
                if (dialog) {
                    out.push(dialog);
                }
                if (out.length >= DIALOG_LIMIT) {
                    break;
                }
            }
            return write(DIALOGS_KEY, out);
        },

        /**
         * Add a dialog to the memory. The newest one is the first.
         *
         * @param {object} dialog
         * @returns {Promise<void>}
         */
        async addDialog(dialog) {
            const clean = readDialog(dialog);
            if (!clean) {
                return;
            }
            const list = this.dialogs().filter((item) => item.id !== clean.id);
            list.unshift(clean);
            await this.saveDialogs(list);
        },

        /**
         * Forget a dialog.
         *
         * @param {string} id
         * @returns {Promise<void>}
         */
        async removeDialog(id) {
            const list = this.dialogs().filter((item) => item.id !== String(id ?? ''));
            await this.saveDialogs(list);
        },

        /**
         * Forget everything.
         *
         * @returns {Promise<void>}
         */
        async clear() {
            await write(DIALOGS_KEY, []);
        },
    };
}
