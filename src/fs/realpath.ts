/**
 * The real name of a path on any volume: the disk of the system, a RAM disk, a network
 * share.
 *
 * Node.js has two realpaths, and they are not the same.
 *
 * The native one (`fs.realpathSync.native`) asks the driver of the volume for the identity
 * of the file: it is fast, and it is exact. But a driver that does not know the files of
 * the volume the way NTFS knows them — a RAM disk, some network mounts, some virtual
 * drives — has no answer to give, and says `EISDIR` about a file that is plainly there.
 * Every path of the house breaks at once, and the reason is written far from the cause:
 * the volume, not the path.
 *
 * The second one (`fs.realpathSync`) is written in JavaScript: it walks the path and reads
 * the links by itself, and it asks the volume nothing it cannot answer. It is slower, and
 * it works everywhere.
 *
 * So the native one answers first, and the walk answers when the volume cannot. A path
 * that is not there is not there on any volume: the answer of the helper is `undefined`.
 */

import * as fs from "fs";
import * as path from "path";

/** The resolver of a path: the real name of it, or a throw. */
export type RealpathFn = (target: string) => string;

/** The native resolver: the driver of the volume answers. */
const nativeRealpath: RealpathFn = (target) => (fs.realpathSync.native ?? fs.realpathSync)(target);

/** The walk of Node.js: the links are read by the resolver itself. */
const walkRealpath: RealpathFn = (target) => fs.realpathSync(target);

/**
 * The real name of a path.
 *
 * @param target the path to resolve
 * @param options the resolvers: the native one and the walk of Node.js. They are
 *   parameters so that the fallback may be tested without a RAM disk.
 * @returns the real name of the path, or `undefined` when it is not there
 */
export function resolveRealPath(
    target: string,
    options: { native?: RealpathFn | null; walk?: RealpathFn | null } = {}
): string | undefined {
    const wanted = String(target ?? "");
    if (!wanted) { return undefined; }
    const native = options.native === undefined ? nativeRealpath : options.native;
    const walk = options.walk === undefined ? walkRealpath : options.walk;
    if (native) {
        try {
            return path.resolve(native(wanted));
        } catch {
            // The volume cannot answer — a RAM disk says `EISDIR` about a file that is
            // plainly there. The walk of Node.js answers instead.
        }
    }
    if (walk) {
        try {
            return path.resolve(walk(wanted));
        } catch {
            // The path is not there: it is not there on any volume.
        }
    }
    return undefined;
}

/**
 * The real name of a path, or the path itself when the volume cannot answer.
 *
 * The anchor of a link needs a path and not a question: when the volume is silent, the
 * path as it is written is the best answer there is.
 *
 * @param target the path to resolve
 * @param options the resolvers: the native one and the walk of Node.js
 * @returns the real name of the path, or the path itself
 */
export function resolveRealPathOrSelf(
    target: string,
    options: { native?: RealpathFn | null; walk?: RealpathFn | null } = {}
): string {
    return resolveRealPath(target, options) ?? path.resolve(String(target ?? ""));
}
