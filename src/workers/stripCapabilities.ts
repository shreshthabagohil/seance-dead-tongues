// ============================================================
// Séance: Dead Tongues — stripCapabilities.ts
// Removes network and storage globals from an interpreter worker.
// ============================================================

/**
 * Hide the named globals from `target` (the worker's `self`).
 *
 * Plain assignment (`self.caches = undefined`) throws in a module worker for
 * getter-only properties such as `caches` and `indexedDB`. defineProperty puts
 * an own property in front of the getter instead, so the strip really happens
 * and a failure to strip stops the worker instead of leaving the capability.
 */
export function stripCapabilities(target: object, names: readonly string[]): void {
  for (const name of names) {
    Object.defineProperty(target, name, { value: undefined, configurable: true });
  }
}
