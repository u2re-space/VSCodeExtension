/**
 * @file src/agent/approval.mjs
 * @module agent/approval
 * @purpose The rights of the tools the editor holds for itself.
 *
 *   The server of the 0.3.0 asks the user for a tool only when the **server** runs it:
 *   a client that holds a tool runs it itself, and the server trusts the client — "a
 *   holder of the extension has already asked its own user".
 *
 *   So the editor asks. The gate holds the memory of the decisions: a tool of the
 *   category `read` goes free, a tool of the category `write` or `exec` asks, and the
 *   answer "always" remembers the tool for the life of the panel.
 *
 *   The rule of the memory is the rule of the house: a remembered "yes" for the writing
 *   of a file says nothing about the running of a command. The key is the tool and its
 *   category.
 *
 * @depends none
 * @usedBy agent/index
 * @exports APPROVE_CATEGORIES, approvalKey, createApprovalGate
 * @ai.tags approval, rights, tools
 * @ai.hint pure
 */

/** The categories of the tools that ask the user. */
export const APPROVE_CATEGORIES = Object.freeze(['write', 'exec']);

/**
 * The key of a remembered decision: the tool and its category.
 *
 * @param {string} name
 * @param {string} category
 * @returns {string}
 */
export function approvalKey(name, category) {
    return `${String(name ?? '')}::${String(category ?? '')}`;
}

/**
 * The gate of the rights of the editor.
 *
 * @param {{ ask: Function, remember?: Set<string>, now?: () => number, ttlMs?: number }} options
 *   `ask` — вопрос пользователю: `async (request) => 'yes' | 'no' | 'always' | 'abort'`.
 * @returns {{ needs: Function, request: Function, forget: Function, remembered: Function }}
 * @ai.hint pure
 */
export function createApprovalGate({ ask, remember = new Set(), now = () => Date.now(), ttlMs = 3_600_000 }) {
    // The memory with the time of every decision: a decision of an hour ago is not a
    // decision any more.
    const memory = new Map();

    const rememberKey = (name, category) => {
        const key = approvalKey(name, category);
        memory.set(key, { at: now() });
        remember.add(key);
        return key;
    };

    const rememberedKey = (name, category) => {
        const key = approvalKey(name, category);
        const item = memory.get(key);
        if (!item) {
            return false;
        }
        if (now() - item.at > ttlMs) {
            memory.delete(key);
            remember.delete(key);
            return false;
        }
        return true;
    };

    return {
        /**
         * Whether the tool asks the user.
         *
         * @param {string} name
         * @param {string} category
         * @returns {boolean}
         */
        needs(name, category) {
            if (!APPROVE_CATEGORIES.includes(String(category ?? ''))) {
                return false;
            }
            return !rememberedKey(name, category);
        },

        /**
         * The question of the rights of the tool.
         *
         * A tool that goes free is allowed without a question. A tool that asks waits
         * for the answer of the user — and a broken answer is a refusal, never a
         * permission.
         *
         * @param {{ name: string, category: string, preview?: string, title?: string }} request
         * @returns {Promise<boolean>} whether the tool may run
         */
        async request({ name, category, preview = '', title = '' }) {
            if (!this.needs(name, category)) {
                return true;
            }
            let decision = 'no';
            try {
                decision = await ask({ name, category, preview, title });
            } catch {
                return false;
            }
            if (decision === 'yes' || decision === 'always') {
                if (decision === 'always') {
                    rememberKey(name, category);
                }
                return true;
            }
            return false;
        },

        /**
         * Forget everything.
         *
         * @returns {void}
         */
        forget() {
            memory.clear();
            remember.clear();
        },

        /**
         * The number of the remembered decisions.
         *
         * @returns {number}
         */
        size() {
            return memory.size;
        },
    };
}
