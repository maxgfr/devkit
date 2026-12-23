/**
 * Storage keys of the texts pasted in Utils: tokens, API answers, passwords to hash. They live in session storage, gone
 * when the browser quits. Earlier versions wrote them to the disk, from where an update removes them.
 */
export const PASTED_TEXT_KEYS = ["util.json", "util.jwt", "util.encode", "util.hash", "util.diff.a", "util.diff.b"];
