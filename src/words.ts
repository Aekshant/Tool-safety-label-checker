// Word lists. `delete` words mean the thing is gone. `detach` words remove a link or
// change state, where reasonable people disagree, so they never produce an error alone.
const DELETE = new Set(['delete', 'destroy', 'purge', 'erase', 'wipe']);
const WRITE = new Set([
  'create', 'update', 'add', 'set', 'send', 'upload', 'edit', 'modify', 'insert', 'upsert',
  'replace', 'rename', 'move', 'archive', 'publish', 'assign', 'invite', 'cancel', 'approve',
  'reject', 'merge', 'import', 'enable', 'disable', 'remove', 'write', 'patch', 'append',
  ...DELETE
]);
const READ = new Set([
  'get', 'list', 'search', 'find', 'read', 'fetch', 'retrieve', 'query', 'lookup', 'check',
  'count', 'preview', 'view', 'describe', 'validate', 'verify', 'export', 'download'
]);

export function words(identifier: string): string[] {
  return identifier
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** `delete_offer`, `bulkDeleteRows`, `contacts_delete`; not `list_deleted_users`. */
export function namesDelete(identifier: string): boolean {
  let w = words(identifier);
  return !READ.has(w[0] ?? '') && w.some(x => DELETE.has(x));
}

/** The whole tool is a delete, so its verb comes first or last. */
export function isDeleteVerb(identifier: string): boolean {
  let w = words(identifier).filter(x => !['bulk', 'batch', 'permanently', 'soft', 'hard'].includes(x));
  return DELETE.has(w[0] ?? '') || (DELETE.has(w.at(-1) ?? '') && w.length <= 3);
}

export function startsWithWrite(identifier: string): boolean {
  return WRITE.has(words(identifier)[0] ?? '');
}
