/**
 * @file src/agent/models.mjs
 * @module agent/models
 * @purpose The models of the house: the list the panel shows and the choice of the user.
 *
 *   The models are the ones of the **server**: the editor asks the MCP server of the
 *   package for its configuration (`ai-serve://config`) and reads the groups and the
 *   families of the models from it. So the list is never out of date — a model that the
 *   house adds tomorrow is in the panel tomorrow.
 *
 *   Two lists, because the two models are different things:
 *
 *   - the model of the **agent** — the one that reads the project and writes the files;
 *   - the model of the **completion** — the one that answers the caret. It is a small
 *     action, and it has its own model.
 *
 *   The choice of the panel is per run: the user picks the model of the next question
 *   without touching the settings. The settings hold the **default** of the choice.
 *
 * @depends none
 * @usedBy agent/index
 * @exports readModelCatalog, modelOptions, MODEL_KIND
 * @ai.tags models, catalog, picker
 * @ai.hint pure
 */

/** The kinds of the models the panel shows. */
export const MODEL_KIND = Object.freeze({
    agent: 'agent',
    completion: 'completion',
});

/**
 * The names of the models of one list.
 *
 * @param {object} config the configuration of the server
 * @param {string} kind `agent` or `completion`
 * @returns {string[]}
 */
export function modelNames(config, kind = MODEL_KIND.agent) {
    const out = [];
    const push = (value) => {
        const text = typeof value === 'string' ? value.trim() : '';
        if (text && !out.includes(text)) {
            out.push(text);
        }
    };
    // The model of the house comes first: it is the model of the run.
    if (kind === MODEL_KIND.agent) {
        push(config?.model);
    } else {
        // The model of the completion comes first: it is the model of the ghost text.
        push(config?.completion?.model);
    }
    // The groups and the families: the server resolves them and picks the member that
    // fits the work.
    for (const list of Object.values(config?.modelGroups ?? {})) {
        for (const member of Array.isArray(list) ? list : []) {
            push(typeof member === 'string' ? member : member?.model);
        }
    }
    for (const list of Object.values(config?.modelFamilies ?? {})) {
        for (const member of Array.isArray(list) ? list : []) {
            push(member);
        }
    }
    return out;
}

/**
 * The list of the models of the panel, with the labels of them.
 *
 * The label is the name of the model without the prefix of the vendor: `minimax/` is the
 * name of the vendor, and the user reads `minimax-m3.1-flash`.
 *
 * The **groups** and the **families** of the house come first: they are the shortcuts —
 * the server picks the member of them that fits the work. A group is `group:small`, a
 * family is `family:gemini`.
 *
 * @param {object} config the configuration of the server
 * @param {string} kind `agent` or `completion`
 * @returns {{ id: string, label: string, title: string, group: boolean }[]}
 */
export function modelOptions(config, kind = MODEL_KIND.agent) {
    const shortcuts = [];
    for (const name of Object.keys(config?.modelGroups ?? {})) {
        shortcuts.push(`group:${name}`);
    }
    for (const name of Object.keys(config?.modelFamilies ?? {})) {
        shortcuts.push(`family:${name}`);
    }
    const names = [...shortcuts, ...modelNames(config, kind)];
    const out = [];
    for (const id of names) {
        if (out.some((option) => option.id === id)) {
            continue;
        }
        const isGroup = id.startsWith('group:') || id.startsWith('family:');
        const label = id.includes('/')
            ? id.slice(id.lastIndexOf('/') + 1)
            : id.startsWith('group:')
                ? `группа: ${id.slice('group:'.length)}`
                : id.startsWith('family:')
                    ? `семейство: ${id.slice('family:'.length)}`
                    : id;
        const title = id.startsWith('group:')
            ? `The group of the house: the server picks the member of it`
            : id.startsWith('family:')
                ? `The family of the house: the server picks the member of it`
                : id;
        out.push({ id, label, title, group: isGroup });
    }
    return out;
}

/**
 * The catalog of the models, read from the server.
 *
 * The MCP server of the package publishes its configuration as `ai-serve://config`. The
 * editor asks for it over the route `/mcp` of the same port, with the same token.
 *
 * @param {{ readResource: Function }} client the client of MCP
 * @returns {Promise<{ agent: object[], completion: object[], model: string|null }>}
 */
export async function readModelCatalog(client) {
    const empty = { agent: [], completion: [], model: null };
    if (!client || typeof client.readResource !== 'function') {
        return empty;
    }
    let text = '';
    try {
        text = await client.readResource('ai-serve://config');
    } catch {
        return empty;
    }
    if (typeof text !== 'string' || !text.trim()) {
        return empty;
    }
    let config;
    try {
        config = JSON.parse(text);
    } catch {
        return empty;
    }
    if (!config || typeof config !== 'object') {
        return empty;
    }
    return {
        agent: modelOptions(config, MODEL_KIND.agent),
        completion: modelOptions(config, MODEL_KIND.completion),
        model: typeof config.model === 'string' ? config.model : null,
    };
}
