#!/usr/bin/env node
// Validates a repository's sole authored-documentation registry. No tracked file stores a value that
// depends on the merged tree: a stamp of a whole scope cannot be correct on any branch before the
// merge, so a domain carries no digest and two branches that edit one domain's sources merge without
// a conflict. Keeping a document aligned with its sources is a review duty. The
// stores of the stamped design, the domain keys `sourceDigest` and `contentDigest`, the top-level keys
// `digestStore` and `digestRule`, and every file under `<hub>/98 System/Digests/`, are retired: check
// fails while any of them is present, and sync removes them.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWrite, pathMatchesGlob, safeRelative, sha256, toPosix } from './context-index-lib.mjs';
import { safePath, scopeValidationErrors } from './record-lib.mjs';

const REQUIRED = new Set(['architecture', 'contracts', 'data-model', 'engineering-standards', 'api-reference', 'ci-delivery', 'infrastructure', 'observability', 'design-system', 'guides', 'atlas']);
const TOP_KEYS_V1 = new Set(['version', 'hub', 'domains']);
const TOP_KEYS_V2 = new Set(['version', 'hub', 'runs', 'recordCollections', 'legacyPaths', 'domains']);
const TOP_KEYS_V3 = new Set([...TOP_KEYS_V2, 'drafts', 'state']);
const TOP_KEYS = { 1: TOP_KEYS_V1, 2: TOP_KEYS_V2, 3: TOP_KEYS_V3 };
const MIN_STANDARD = { 2: 4, 3: 5 };
const LEGACY_DISPOSITIONS = { 2: ['pointer', 'tombstone'], 3: ['pointer', 'tombstone', 'relocated', 'removed'] };
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KEYS = new Set(['id', 'path', 'status', 'evidence', 'sources']);
const COLLECTION_KEYS = new Set(['id', 'collectionUuid', 'identityVersion', 'root', 'inventory', 'citations', 'curationLedger', 'index', 'scopes']);
const COLLECTION_KEYS_V2 = new Set([...COLLECTION_KEYS, 'classificationVersion']);
const LEGACY_KEYS = new Set(['path', 'disposition', 'target', 'requiredBy']);
const LEGACY_KEYS_REMOVED = new Set(['path', 'disposition', 'requiredBy']);
const RECORDS_ROOT = '98 System/Records/';
// The retired digest stores. Their names stay here only so check can name them and sync can remove them.
const RETIRED_TOP_KEYS = ['digestStore', 'digestRule'];
const RETIRED_DOMAIN_KEYS = ['sourceDigest', 'contentDigest'];
const RETIRED_DIGESTS_DIR = '98 System/Digests';
const SYNC_FIX = 'run docs-manifest.mjs sync to remove it';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function die(message, code = 1) { console.error(`x ${message}`); process.exit(code); }
// sync still accepts --base, --all, --index, --only, and --attested and ignores them, so a caller
// written for the stamped design does not fail on a flag.
function usage() { die('usage: docs-manifest.mjs check|sync|plan|runs [--root <repo>] [--out <file>] [--index] [--now <YYYY-MM-DD>]', 2); }
function flags(args) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === '--all' || key === '--index') { if (out[key]) usage(); out[key] = true; continue; }
    if (!['--root', '--out', '--base', '--only', '--attested', '--now'].includes(key) || out[key]) usage();
    const value = args[++i];
    if (!value || value.startsWith('--')) usage();
    out[key] = value;
  }
  return out;
}
// Git plumbing that outruns this limit is killed and the call throws (code ETIMEDOUT), so every caller
// fails: check and sync exit non-zero, and a timeout never reads as a clean verdict.
const GIT_MS = 30_000;
function gitPaths(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: GIT_MS, killSignal: 'SIGKILL' })
    .split('\0').filter(Boolean).map((path) => toPosix(path));
}
// Page digest helpers. A domain no longer carries a digest, but check-vault-standard.mjs (rule 15)
// imports these to digest the sources a state page declares. A digest rule names what a digest
// hashes for each file. `raw-bytes-v1` hashes the path and the bytes, so a CRLF checkout and an LF
// checkout of one commit give different digests. `git-clean-object-v1` hashes the rule name once,
// then the path and the git object id of the file's clean form (what `git add` would store), so every
// checkout of one commit gives the same digest. The id follows the repository's object format and
// clean filters.
export const DIGEST_RULES = Object.freeze(['raw-bytes-v1', 'git-clean-object-v1']);
const [RAW_RULE, CLEAN_RULE] = DIGEST_RULES;
// The rule a manifest selects through its `digestRule` key, raw without the key, or null for an unknown
// value. The manifest check rejects the key, so on a valid manifest this is always the raw rule.
export const digestRuleOf = (manifest) => {
  const rule = manifest && Object.hasOwn(manifest, 'digestRule') ? manifest.digestRule : RAW_RULE;
  return DIGEST_RULES.includes(rule) ? rule : null;
};
// Clean object ids of working-tree files, in the order of `paths`. A path with a line break cannot go
// through `--stdin-paths`, so each of those costs one process.
function gitCleanObjectIds(root, paths) {
  if (!paths.length) return [];
  const options = { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: GIT_MS, killSignal: 'SIGKILL' };
  if (paths.some((path) => /[\r\n]/.test(path))) {
    return paths.map((path) => execFileSync('git', ['hash-object', `--path=${path}`, '--', path], options).trim());
  }
  const output = execFileSync('git', ['hash-object', '--stdin-paths'], { ...options, input: `${paths.join('\n')}\n` }).trimEnd();
  const ids = output ? output.split(/\r?\n/) : [];
  if (ids.length !== paths.length) throw new Error('git returned an incomplete clean-object id set');
  return ids;
}
// `input` is `{ read }` for the raw rule (path to bytes) or `{ oids }` for the clean-object rule
// (sorted paths to their object ids, in order).
const hashInput = (paths, { read, oids }) => {
  const hash = createHash('sha256');
  const sorted = [...paths].sort();
  if (!oids) for (const path of sorted) { hash.update(path); hash.update('\0'); hash.update(read(path)); hash.update('\0'); }
  else {
    const ids = oids(sorted);
    hash.update(CLEAN_RULE); hash.update('\0');
    for (const [index, path] of sorted.entries()) { hash.update(path); hash.update('\0'); hash.update(ids[index]); hash.update('\0'); }
  }
  return hash.digest('hex');
};
// The raw-bytes digest of `paths`. Kept for callers that predate the rule; use digestPaths to follow a manifest.
export function hashPaths(root, paths, read = (path) => readFileSync(resolve(root, path))) {
  return hashInput(paths, { read });
}
// The working-tree digest of `paths` under a digest rule. An unknown rule throws, so no caller hashes raw by mistake.
export function digestPaths(root, paths, rule = RAW_RULE) {
  if (!DIGEST_RULES.includes(rule)) throw new Error(`unknown digest rule ${JSON.stringify(rule)}; use ${DIGEST_RULES.join(' or ')}`);
  return hashInput(paths, rule === CLEAN_RULE ? { oids: (sorted) => gitCleanObjectIds(root, sorted) } : { read: (path) => readFileSync(resolve(root, path)) });
}
// A state page that declares `sources:` matches its patterns against the repository file list with
// these, and the manifest check matches domain sources the same way. `skip` drops files the owner must
// not count.
export const repoFiles = (root) => gitPaths(root, ['ls-files', '-co', '--exclude-standard', '-z']);
export const matchSources = (files, patterns, skip = () => false) =>
  files.filter((file) => patterns.some((pattern) => pathMatchesGlob(pattern, file)) && !skip(file));
// A snapshot is the file view the checks run against: the working tree (the default) or the index
// (check --index, the files a commit takes). It lists the files and resolves a domain's page or
// folder. The working-tree listing is `ls-files -co`, so untracked files count. That listing also
// keeps a tracked file deleted on disk until the deletion is staged, so every check passes `exists`
// first and a deleted file drops out.
function workingSnapshot(root) {
  const files = repoFiles(root);
  return {
    files, tracked: gitPaths(root, ['ls-files', '-z']),
    exists: (path) => existsSync(resolve(root, path)),
    contents(hub, path) {
      const absolute = resolve(root, hub, path);
      if (!existsSync(absolute)) return [];
      if (statSync(absolute).isFile()) return [`${hub}/${path}`];
      const prefix = `${hub}/${path}/`;
      return files.filter((entry) => entry.startsWith(prefix) && existsSync(resolve(root, entry)));
    },
  };
}
// The index listing is NUL-separated records of `<mode> <sha> <stage>\t<path>`. A gitlink (a
// submodule commit) has no blob, so it drops out. Only the manifest's bytes are read, one blob.
function indexSnapshot(root) {
  const shaByPath = new Map();
  const listing = execFileSync('git', ['ls-files', '-s', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: GIT_MS, killSignal: 'SIGKILL' });
  for (const record of listing.split('\0').filter(Boolean)) {
    const tab = record.indexOf('\t');
    const [mode, sha, stage] = record.slice(0, tab).split(' ');
    const path = record.slice(tab + 1);
    if (stage !== '0') die(`the index has unmerged paths (${path}); resolve them before using --index`);
    if (mode !== '160000') shaByPath.set(path, sha);
  }
  const files = [...shaByPath.keys()];
  return {
    files, tracked: files, exists: (path) => shaByPath.has(path),
    read: (path) => execFileSync('git', ['cat-file', 'blob', shaByPath.get(path)], { cwd: root, maxBuffer: 64 * 1024 * 1024, timeout: GIT_MS, killSignal: 'SIGKILL' }),
    contents(hub, path) {
      if (shaByPath.has(`${hub}/${path}`)) return [`${hub}/${path}`];
      const prefix = `${hub}/${path}/`;
      return files.filter((entry) => entry.startsWith(prefix));
    },
  };
}
const MANIFEST_SUFFIX = '/98 System/DOCS_MANIFEST.json';
// `fromSnapshot` reads the manifest bytes from the index instead of the file on disk. `check --index`
// uses it, so it validates the manifest the commit would carry.
function findManifest(snap, root, fromSnapshot) {
  const candidates = snap.files.filter((file) => file.endsWith(MANIFEST_SUFFIX));
  if (candidates.length !== 1) die(candidates.length ? `multiple documentation manifests found: ${candidates.join(', ')}` : 'no documentation manifest found at <hub>/98 System/DOCS_MANIFEST.json');
  const path = resolve(root, candidates[0]);
  let manifest;
  try { manifest = JSON.parse(fromSnapshot ? snap.read(candidates[0]).toString('utf8') : readFileSync(path, 'utf8')); } catch (error) { die(`cannot parse documentation manifest: ${error.message}`); }
  const hub = candidates[0].slice(0, -MANIFEST_SUFFIX.length);
  if (!manifest || manifest.hub !== hub) die(`documentation manifest hub must equal ${hub}`);
  return { path, manifest, hub };
}
// A domain source entry is an include glob, an exclusion `!<glob>`, or a path-only entry
// `paths:<prefix>@<depth>`, which names the layout of a folder, down to `depth` segments, as a source
// rather than its file bytes. A `paths:` entry that does not parse lands in `malformed`, which inspect
// reports.
const PATH_ONLY_RE = /^paths:(.*)@([1-9][0-9]?)$/;
const PATH_ONLY_MAX_DEPTH = 32;
function sourceEntries(entries) {
  const out = { includes: [], exclusions: [], pathOnly: [], malformed: [] };
  for (const entry of entries) {
    if (entry.startsWith('!')) { out.exclusions.push(entry.slice(1)); continue; }
    if (!entry.startsWith('paths:')) { out.includes.push(entry); continue; }
    const match = PATH_ONLY_RE.exec(entry);
    const depth = Number(match?.[2]);
    if (match && safeRelative(match[1]) && !/[*?]/.test(match[1]) && depth <= PATH_ONLY_MAX_DEPTH) out.pathOnly.push({ entry, prefix: match[1], depth });
    else out.malformed.push(entry);
  }
  return out;
}
// Segments below a path-only prefix, or 0 when the path is not under it.
const depthBelow = (prefix, path) => (path.startsWith(`${prefix}/`) ? path.slice(prefix.length + 1).split('/').length : 0);
const excluded = (exclusions, file) => exclusions.some((glob) => pathMatchesGlob(glob, file));
// What a domain's entries select: include matches outside the hub less the exclusions, whether each
// path-only entry has any file below its prefix outside the hub, and the domain's own page or folder.
// `snap.exists` drops a tracked file deleted on disk that the working listing still holds.
function domainInputs(snap, hub, domain) {
  const { includes, exclusions, pathOnly } = sourceEntries(domain.sources);
  const matched = matchSources(snap.files, includes, (file) => file.startsWith(`${hub}/`) || !snap.exists(file));
  const live = ({ prefix }) => snap.files.some((file) => depthBelow(prefix, file) && !file.startsWith(`${hub}/`) && snap.exists(file));
  return {
    sources: exclusions.length ? matched.filter((file) => !excluded(exclusions, file)) : matched,
    paths: pathOnly.map((spec) => ({ ...spec, live: live(spec) })),
    contents: snap.contents(hub, domain.path),
  };
}
// One error per source entry that selects nothing: an include that matches no file outside the hub,
// an exclusion that removes no included file, or a path-only entry with no file below its prefix.
function deadSourceErrors(snap, hub, domain, inputs) {
  const { includes, exclusions } = sourceEntries(domain.sources);
  const candidates = snap.files.filter((file) => !file.startsWith(`${hub}/`));
  const matched = exclusions.length ? matchSources(candidates, includes, (file) => !snap.exists(file)) : [];
  const dead = [
    ...includes.filter((pattern) => !candidates.some((file) => pathMatchesGlob(pattern, file) && snap.exists(file))),
    ...exclusions.filter((glob) => !matched.some((file) => pathMatchesGlob(glob, file))).map((glob) => `!${glob}`),
    ...inputs.paths.filter(({ live }) => !live).map(({ entry }) => entry),
  ];
  return dead.map((pattern) => `${domain.id} source pattern '${pattern}' matches no repository files`);
}
function exactKeys(value, keys, label, errors) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) { errors.push(`${label} must be an object`); return false; }
  for (const key of Object.keys(value)) if (!keys.has(key)) errors.push(`${label} has unknown key ${key}`);
  for (const key of keys) if (!(key in value)) errors.push(`${label} is missing ${key}`);
  return true;
}
function standardVersion(root, hub) {
  const path = resolve(root, hub, 'Standard.md');
  if (!existsSync(path)) return null;
  const match = readFileSync(path, 'utf8').replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const value = match[1].split(/\r?\n/).map((line) => /^standard-version:\s*["']?([^"']+?)["']?\s*$/.exec(line)).find(Boolean)?.[1];
  return value === undefined ? null : Number(value);
}
const uniqueArray = (value, valid) => Array.isArray(value) && value.every(valid) && new Set(value).size === value.length;
// Manifest v3 profile blocks. This function validates their shape. Only `drafts.statuses` has a
// readers, check-vault-standard.mjs (rules 9 and 11 to 15) for `drafts.statuses` and
// `drafts.maxAgeDays`. No code reads `runs.tracking`, `runs.retain`, or `state`.
function inspectProfileV3(manifest, errors) {
  const { runs, drafts, state } = manifest;
  if (exactKeys(runs, new Set(['tracking', 'retain']), 'runs', errors)) {
    if (!['tracked', 'closeout', 'ignored'].includes(runs.tracking)) errors.push('runs.tracking must be tracked, closeout, or ignored');
    if (!uniqueArray(runs.retain, safeRelative)) errors.push('runs.retain must be an array of unique safe run-relative globs');
    else if (runs.retain.length && runs.tracking !== 'closeout') errors.push('runs.retain applies only when runs.tracking is closeout');
  }
  if (exactKeys(drafts, new Set(['maxAgeDays', 'statuses']), 'drafts', errors)) {
    if (!Number.isInteger(drafts.maxAgeDays) || drafts.maxAgeDays < 1) errors.push('drafts.maxAgeDays must be a positive integer');
    if (!uniqueArray(drafts.statuses, (status) => typeof status === 'string' && SLUG_RE.test(status))
      || !drafts.statuses.length) errors.push('drafts.statuses must be a non-empty array of unique slug statuses');
  }
  if (!state || typeof state !== 'object' || Array.isArray(state)) { errors.push('state must be an object'); return; }
  const surfaces = new Set();
  for (const [surface, spec] of Object.entries(state)) {
    const folded = surface.toLowerCase();
    if (!safeRelative(surface) || !folded.endsWith('.md') || /[*?]/.test(surface) || surfaces.has(folded)) errors.push(`state surface ${surface} must be a unique hub-relative Markdown path`);
    surfaces.add(folded);
    if (exactKeys(spec, new Set(['budgetWords']), `state surface ${surface}`, errors)
      && (!Number.isInteger(spec.budgetWords) || spec.budgetWords < 1)) errors.push(`state surface ${surface} budgetWords must be a positive integer`);
  }
}
function inspectCollections(root, manifest, hub, files, tracked, errors) {
  if (manifest.version !== 2 && manifest.version !== 3) return;
  if (manifest.version === 3) inspectProfileV3(manifest, errors);
  else if (!exactKeys(manifest.runs, new Set(['tracking']), 'runs', errors)
    || !['tracked', 'ignored'].includes(manifest.runs?.tracking)) errors.push('runs.tracking must be tracked or ignored');
  if (!Array.isArray(manifest.recordCollections)) errors.push('recordCollections must be an array');
  if (!Array.isArray(manifest.legacyPaths)) errors.push('legacyPaths must be an array');
  const collections = Array.isArray(manifest.recordCollections) ? manifest.recordCollections : [];
  const legacyPaths = Array.isArray(manifest.legacyPaths) ? manifest.legacyPaths : [];
  if (Array.isArray(manifest.legacyPaths) && manifest.legacyPaths.length
    && !collections.length) {
    errors.push('legacyPaths require a record collection so CI can verify their evidence');
  }
  const ids = new Set(); const uuids = new Set(); const roots = [];
  for (const collection of collections) {
    const collectionKeys = Object.hasOwn(collection || {}, 'classificationVersion') ? COLLECTION_KEYS_V2 : COLLECTION_KEYS;
    if (!exactKeys(collection, collectionKeys, `record collection ${collection?.id || '<unknown>'}`, errors)) continue;
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(collection?.id || '') || ids.has(collection.id)) errors.push(`invalid or duplicate record collection id ${collection?.id}`);
    else ids.add(collection.id);
    if (!UUID_RE.test(collection?.collectionUuid || '') || uuids.has(collection.collectionUuid?.toLowerCase())) errors.push(`${collection?.id || 'record collection'} has an invalid or duplicate collectionUuid`);
    else uuids.add(collection.collectionUuid.toLowerCase());
    if (collection?.identityVersion !== 1) errors.push(`${collection?.id || 'record collection'} identityVersion must be 1`);
    if (!safePath(collection?.root)) errors.push(`${collection?.id || 'record collection'} root must be a safe repository-relative path`);
    else {
      const normalized = collection.root.toLowerCase();
      if (roots.some((root) => normalized === root || normalized.startsWith(`${root}/`) || root.startsWith(`${normalized}/`))) errors.push(`${collection.id} root overlaps another record collection`);
      roots.push(normalized);
      const prefix = `${collection.root}/`; const foldedPrefix = prefix.toLowerCase();
      const aliases = files.filter((file) => file.toLowerCase().startsWith(foldedPrefix) && !file.startsWith(prefix));
      if (aliases.length) errors.push(`${collection.id} root casing differs from Git index: ${aliases.join(', ')}`);
    }
    for (const key of ['inventory', 'citations', 'curationLedger', 'index']) {
      if (!safePath(collection?.[key]) || !collection[key].startsWith(RECORDS_ROOT)) errors.push(`${collection?.id || 'record collection'} ${key} must be inside ${RECORDS_ROOT}`);
      else if (safePath(collection?.root)) {
        const generatedPath = `${hub}/${collection[key]}`;
        const foldedGenerated = generatedPath.toLowerCase(); const foldedRoot = collection.root.toLowerCase();
        if (foldedGenerated === foldedRoot || foldedGenerated.startsWith(`${foldedRoot}/`)) {
          errors.push(`${collection.id} generated ${key} overlaps its immutable root`);
        }
      }
    }
    const collectionLabel = collection?.id || 'record collection';
    errors.push(...scopeValidationErrors(collection, tracked).map((error) => `${collectionLabel} ${error}`));
  }
  const generated = new Set();
  for (const collection of collections) for (const key of ['inventory', 'citations', 'curationLedger', 'index']) {
    if (!collection || typeof collection !== 'object' || Array.isArray(collection)) continue;
    const path = `${hub}/${collection[key]}`.toLowerCase();
    if (generated.has(path)) errors.push(`${collection.id} reuses generated record path ${collection[key]}`);
    generated.add(path);
  }
  const legacy = new Set();
  for (const [index, entry] of legacyPaths.entries()) {
    const disposition = LEGACY_DISPOSITIONS[manifest.version].includes(entry?.disposition) ? entry.disposition : null;
    exactKeys(entry, disposition === 'removed' ? LEGACY_KEYS_REMOVED : LEGACY_KEYS, `legacy path ${index + 1}`, errors);
    if (!safeRelative(entry?.path) || legacy.has(entry.path?.toLowerCase())) errors.push(`legacy path ${index + 1} has an invalid or duplicate path`);
    else legacy.add(entry.path.toLowerCase());
    if (!disposition) errors.push(`legacy path ${index + 1} has an invalid disposition`);
    if (['relocated', 'removed'].includes(disposition) && safeRelative(entry.path) && existsSync(resolve(root, entry.path))) {
      errors.push(`legacy path ${index + 1} is ${disposition} but still exists on disk`);
    }
    if (disposition === 'relocated' && safeRelative(entry.target) && !existsSync(resolve(root, entry.target))) {
      errors.push(`legacy path ${index + 1} relocated target does not exist`);
    }
    if (safeRelative(entry?.path) && roots.some((root) => entry.path.toLowerCase() === root || entry.path.toLowerCase().startsWith(`${root}/`))) {
      errors.push(`legacy path ${index + 1} overlaps an immutable record root`);
    }
    if (safeRelative(entry?.path) && generated.has(entry.path.toLowerCase())) errors.push(`legacy path ${index + 1} overlaps generated record metadata`);
    if (disposition !== 'removed' && (!safeRelative(entry?.target) || !entry.target.startsWith(`${hub}/`))) errors.push(`legacy path ${index + 1} target must be inside the documentation hub`);
    if (!Array.isArray(entry?.requiredBy) || !entry.requiredBy.length
      || entry.requiredBy.some((item) => !item || typeof item !== 'object' || Array.isArray(item)
        || !['record', 'commit', 'external'].includes(item.kind) || typeof item.ref !== 'string' || !item.ref.trim()
        || Object.keys(item).some((key) => !['kind', 'ref'].includes(key)))) errors.push(`legacy path ${index + 1} needs qualifying requiredBy evidence`);
    if (entry?.requiredBy?.some((item) => item.kind === 'record'
      && !/^REC-[A-Z2-7]{8,26}$/.test(item.ref))) errors.push(`legacy path ${index + 1} record evidence must use a record ID prefix`);
    if (!entry?.requiredBy?.some((item) => item.kind === 'record') && !entry?.requiredBy?.some((item) => item.kind === 'external' || item.kind === 'commit')) errors.push(`legacy path ${index + 1} needs a verifiable control`);
  }
}
// Returns the structural errors, which sync refuses on, apart from the retired digest stores, which
// sync removes. Check fails on either.
function inspect(root, manifest, hub, snap) {
  const errors = []; const retired = [];
  const files = snap.files;
  const tracked = snap.tracked;
  const topKeys = TOP_KEYS[manifest.version] || TOP_KEYS_V1;
  for (const key of Object.keys(manifest)) {
    if (RETIRED_TOP_KEYS.includes(key)) retired.push(`manifest carries retired key ${key}; ${SYNC_FIX}`);
    else if (!topKeys.has(key)) errors.push(`manifest has unknown key ${key}`);
  }
  const digestPrefix = `${hub}/${RETIRED_DIGESTS_DIR}/`;
  const digestFiles = files.filter((file) => file.startsWith(digestPrefix) && snap.exists(file));
  if (digestFiles.length) retired.push(`${digestFiles.length} retired digest file(s) remain under ${digestPrefix} (${digestFiles.slice(0, 3).join(', ')}${digestFiles.length > 3 ? ', ...' : ''}); run docs-manifest.mjs sync to delete them`);
  for (const key of topKeys) if (!(key in manifest)) errors.push(`manifest is missing ${key}`);
  if (![1, 2, 3].includes(manifest.version) || !safeRelative(hub) || !Array.isArray(manifest.domains)) errors.push('manifest must use version 1, 2, or 3, a safe hub, and a domains array');
  const claimedStandard = standardVersion(root, hub); const minStandard = MIN_STANDARD[manifest.version];
  if (minStandard && (!Number.isInteger(claimedStandard) || claimedStandard < minStandard)) errors.push(`manifest version ${manifest.version} requires Standard.md standard-version ${minStandard} or newer`);
  inspectCollections(root, manifest, hub, files, tracked, errors);
  const ids = new Set(); const paths = new Set();
  for (const domain of manifest.domains || []) {
    for (const key of Object.keys(domain)) {
      if (RETIRED_DOMAIN_KEYS.includes(key)) retired.push(`${domain.id || 'domain'} carries retired key ${key}; ${SYNC_FIX}`);
      else if (!KEYS.has(key)) errors.push(`${domain.id || 'domain'} has unknown key ${key}`);
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(domain.id || '') || ids.has(domain.id)) errors.push(`invalid or duplicate domain id ${domain.id}`);
    ids.add(domain.id);
    if (!safeRelative(domain.path) || paths.has(domain.path.toLowerCase())) errors.push(`${domain.id} has invalid or duplicate path`);
    paths.add(domain.path.toLowerCase());
    if (!['current', 'not-applicable'].includes(domain.status)) errors.push(`${domain.id} has invalid status`);
    if (domain.status === 'not-applicable' && (!domain.evidence || domain.evidence.length < 40)) errors.push(`${domain.id} needs concrete not-applicable evidence`);
    const validSources = Array.isArray(domain.sources) && domain.sources.length > 0
      && domain.sources.every((pattern) => typeof pattern === 'string' && pattern);
    if (!validSources) errors.push(`${domain.id} needs source patterns`);
    const entries = validSources ? sourceEntries(domain.sources) : null;
    for (const entry of entries?.malformed || []) errors.push(`${domain.id} has a malformed path-only source entry '${entry}'; use paths:<relative directory>@<depth 1 to ${PATH_ONLY_MAX_DEPTH}>`);
    if (entries && !entries.includes.length && !entries.pathOnly.length && !entries.malformed.length) errors.push(`${domain.id} needs an include or path-only source entry, not only exclusions`);
    const inputs = validSources ? domainInputs(snap, hub, domain) : { sources: [], paths: [], contents: snap.contents(hub, domain.path) };
    if (validSources && !inputs.sources.length && !inputs.paths.some(({ live }) => live)) errors.push(`${domain.id} source patterns match no repository files`);
    if (validSources) errors.push(...deadSourceErrors(snap, hub, domain, inputs));
    if (!inputs.contents.length) errors.push(`${domain.id} target is missing or empty: ${domain.path}`);
  }
  for (const id of REQUIRED) if (!ids.has(id)) errors.push(`missing required documentation domain ${id}`);
  const collectionRoots = (Array.isArray(manifest.recordCollections) ? manifest.recordCollections : [])
    .filter((collection) => collection && typeof collection === 'object' && !Array.isArray(collection))
    .map((collection) => `${collection.root}/`);
  const legacyPaths = new Set((Array.isArray(manifest.legacyPaths) ? manifest.legacyPaths : []).map((entry) => entry?.path));
  const legacy = files.filter((file) => file.startsWith('docs/') && /\.md$/i.test(file)
    && !collectionRoots.some((rootPath) => file.startsWith(rootPath)) && !legacyPaths.has(file));
  if (legacy.length) errors.push(`authored Markdown remains outside ${hub}: ${legacy.join(', ')}`);
  return { errors, retired };
}

// Run retention tiers (code-ops-docs/55 Operations/RUN_RETENTION.md). A run folder under
// `<hub>/80 Runs/` is aged from its YYYY-MM-DD name prefix, or from its mtime when the name has no
// valid date, and falls into one of three tiers. The tiers only classify. Nothing here deletes or moves.
export const RUN_TIER_DAYS = Object.freeze({ active: 30, distillReady: 180 });
const MS_PER_DAY = 86_400_000;
const RUN_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?![0-9])/;
const dayOf = (ms) => Math.floor(ms / MS_PER_DAY);
// The UTC day of a name's date prefix, or null when the name has no prefix or the date does not exist.
function nameDay(name) {
  const m = RUN_DATE_RE.exec(name);
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(year, month - 1, day);
  const date = new Date(ms);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? dayOf(ms) : null;
}
export function runRetentionTier(path, mtimeMs, nowMs = Date.now()) {
  const name = basename(path);
  const byName = nameDay(name);
  const ageDays = Math.max(0, dayOf(nowMs) - (byName ?? dayOf(mtimeMs)));
  const tier = ageDays <= RUN_TIER_DAYS.active ? 'active' : ageDays <= RUN_TIER_DAYS.distillReady ? 'distill-ready' : 'archive';
  return { name, ageDays, source: byName === null ? 'mtime' : 'name', tier };
}
// Read-only: lists the directories directly under a runs folder with their tier, oldest first.
export function listRunTiers(runsDir, nowMs = Date.now()) {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    .map((entry) => runRetentionTier(entry.name, statSync(resolve(runsDir, entry.name)).mtimeMs, nowMs))
    .sort((a, b) => b.ageDays - a.ageDays || a.name.localeCompare(b.name));
}

// Run index (code-ops-docs/55 Operations/RUN_RETENTION.md, "Run index"). `readRunIndex` reads each run
// folder and `renderRunIndex` is the pure page over its rows. The status comes from lines the run
// already holds, so no artifact format is new: the last `Verdict:` or `Status:` line of the first
// source file that has one, else the TASKS.md checkbox count, else null.
const RUN_STATUS_SOURCES = ['CLOSEOUT.md', 'EXECUTIVE_SUMMARY.md', 'RUN_LOG.md', 'TASKS.md'];
const RUN_STATUS_LINE = /^[ \t]*(?:[-*][ \t]+)?\**(?:verdict|status)\**[ \t]*:\**[ \t]*(\S.*)$/i;
const RUN_TASK_LINE = /^[ \t]*[-*][ \t]+\[([ xX])\]/gm;
const RUN_STATUS_MAX = 100;
const RUN_LINKS = Object.freeze([['RUN_LOG', 'RUN_LOG.md', 'isFile'], ['TASKS', 'TASKS.md', 'isFile'], ['reports/', 'reports', 'isDirectory']]);
const statOrNull = (path) => { try { return statSync(path); } catch { return null; } };
function readRunStatus(dir) {
  const texts = RUN_STATUS_SOURCES.map((file) => (statOrNull(resolve(dir, file))?.isFile() ? readFileSync(resolve(dir, file), 'utf8') : ''));
  for (const text of texts) {
    const found = text.split(/\r?\n/).map((line) => RUN_STATUS_LINE.exec(line)?.[1].trim()).filter(Boolean);
    const last = found.at(-1);
    if (last !== undefined) return last.length > RUN_STATUS_MAX ? `${last.slice(0, RUN_STATUS_MAX - 3)}...` : last;
  }
  const boxes = [...texts[RUN_STATUS_SOURCES.indexOf('TASKS.md')].matchAll(RUN_TASK_LINE)];
  return boxes.length ? `${boxes.filter((box) => box[1] !== ' ').length}/${boxes.length} tasks done` : null;
}
// The retention class `co run open` records in SESSION.json, or null for a run that records none.
function readRunRetention(dir) {
  try {
    const cls = JSON.parse(readFileSync(resolve(dir, 'SESSION.json'), 'utf8')).retention;
    return cls === 'evidence' || cls === 'working' ? cls : null;
  } catch { return null; }
}
// Read-only: one row per run folder, with its tier, status, and the key artifacts that exist. A folder
// whose name starts with a dot is tool state, not a run, so it is left out.
export function readRunIndex(runsDir, nowMs = Date.now()) {
  return listRunTiers(runsDir, nowMs).filter((row) => !row.name.startsWith('.')).map((row) => {
    const dir = resolve(runsDir, row.name);
    const artifacts = RUN_LINKS.filter(([, entry, test]) => statOrNull(resolve(dir, entry))?.[test]()).map(([, entry]) => entry);
    return { ...row, status: readRunStatus(dir), artifacts, retention: readRunRetention(dir) };
  });
}
const mdText = (text) => text.replace(/[\\|[\]]/g, '\\$&');
const mdHref = (...parts) => parts.map((part) => encodeURIComponent(part).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');
// Pure: rows from `readRunIndex` in, the page text out. Newest first, ties by name, so equal input gives equal bytes.
export function renderRunIndex(rows, nowMs, generatedNote) {
  const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const table = [...rows].sort((a, b) => a.ageDays - b.ageDays || byName(a, b)).map((row) => {
    const links = RUN_LINKS.filter(([, entry]) => row.artifacts.includes(entry)).map(([label, entry]) => `[${label}](${mdHref(row.name, entry)})`);
    return `| ${mdText(row.name)} | ${row.tier} | ${row.ageDays} | ${row.retention ?? '-'} | ${row.status === null ? '-' : mdText(row.status)} | ${links.join(' ') || '-'} |`;
  });
  const asOf = new Date(dayOf(nowMs) * MS_PER_DAY).toISOString().slice(0, 10);
  return `---\ntype: index\ngenerated: true\n---\n\n${generatedNote}\n\n# Run index\n\n`
    + `Run folders, newest first, with ages counted to ${asOf} (UTC). Tier and age follow \`55 Operations/RUN_RETENTION.md\`. `
    + `Status is the last \`Verdict:\` or \`Status:\` line of \`${RUN_STATUS_SOURCES.join('`, `')}\` (first file that has one), else the TASKS.md checkbox count, else \`-\`.\n\n`
    + (table.length ? `| Run | Tier | Age (days) | Retention | Status | Artifacts |\n| --- | --- | --- | --- | --- | --- |\n${table.join('\n')}\n` : 'No run folders.\n');
}
function reportRuns(root, hub, now) {
  const rows = listRunTiers(resolve(root, hub, '80 Runs'), now);
  for (const tier of ['active', 'distill-ready', 'archive']) {
    const inTier = rows.filter((row) => row.tier === tier);
    console.log(`${tier} (${inTier.length})`);
    for (const row of inTier) console.log(`  ${String(row.ageDays).padStart(4)}d  ${row.source.padEnd(5)}  ${row.name}`);
  }
}

// Import-safe: check-vault-standard.mjs reuses the page digest helpers and the run index above, so the
// CLI runs only when this file is the entry point. A symlinked entry compares by real path.
const isEntry = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isEntry) {
  const command = process.argv[2];
  // migrate moved digests into the retired file store, so it has nothing left to do.
  if (command === 'migrate') die('migrate is retired: the manifest stores no digests; run docs-manifest.mjs sync to remove the retired digest store', 2);
  if (!['check', 'sync', 'plan', 'runs'].includes(command)) usage();
  const f = flags(process.argv.slice(3)); const root = resolve(f['--root'] || process.cwd());
  const nowDay = /^\d{4}-\d{2}-\d{2}$/.test(f['--now'] ?? '') ? nameDay(f['--now']) : null;
  if (f['--now'] !== undefined && nowDay === null) usage();
  const nowDate = nowDay === null ? Date.now() : nowDay * MS_PER_DAY;
  if ((f['--now'] && command !== 'runs') || (command === 'runs' && Object.keys(f).some((key) => !['--root', '--now'].includes(key)))
    || ((f['--attested'] || f['--only']) && command !== 'sync') || (f['--index'] && command === 'plan')) usage();
  // Only check reads the index. sync ignores --index because it edits the working tree.
  const fromIndex = Boolean(f['--index']) && command === 'check';
  const snap = fromIndex ? indexSnapshot(root) : workingSnapshot(root);
  const { path, manifest, hub } = findManifest(snap, root, fromIndex);
  if (command === 'runs') { reportRuns(root, hub, nowDate); process.exit(0); }
  const { errors, retired } = inspect(root, manifest, hub, snap);
  const invalid = (list) => die(`documentation manifest invalid:\n${list.map((error) => `  - ${error}`).join('\n')}`);
  if (command === 'sync') {
    // sync removes the retired digest stores and stamps nothing. It refuses a structurally invalid
    // manifest, so it never rewrites one it cannot vouch for.
    if (errors.length) invalid(errors);
    let keys = 0;
    for (const owner of [manifest, ...manifest.domains]) {
      for (const key of owner === manifest ? RETIRED_TOP_KEYS : RETIRED_DOMAIN_KEYS) if (Object.hasOwn(owner, key)) { delete owner[key]; keys++; }
    }
    const digestsDir = resolve(root, hub, RETIRED_DIGESTS_DIR);
    // Every entry under the folder is retired, so the folder goes with them.
    const digestFiles = existsSync(digestsDir) ? readdirSync(digestsDir, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory()).length : 0;
    rmSync(digestsDir, { recursive: true, force: true });
    const canonical = `${JSON.stringify(manifest, null, 2)}\n`;
    if (readFileSync(path, 'utf8') !== canonical) atomicWrite(path, canonical);
    console.log(`ok documentation manifest synced (${manifest.domains.length} domains, removed ${keys} retired key(s) and ${digestFiles} digest file(s))`);
  } else if (command === 'check') {
    if (errors.length || retired.length) invalid([...errors, ...retired]);
    console.log(`ok documentation manifest (${manifest.domains.length} domains)`);
  } else {
    // plan reports what a change touches and does not depend on digests, so a retired store does not block it.
    if (errors.length) invalid(errors);
    const changed = new Set([...gitPaths(root, ['diff', '--name-only', '-z', 'HEAD', '--']), ...gitPaths(root, ['ls-files', '--others', '--exclude-standard', '-z'])]);
    const records = (manifest.recordCollections || []).map((collection) => {
      const generated = ['inventory', 'citations', 'curationLedger', 'index'].map((key) => `${hub}/${collection[key]}`);
      const affectedSources = [...changed].filter((file) => file === collection.root || file.startsWith(`${collection.root}/`) || generated.includes(file)).sort();
      return { id: collection.id, index: `${hub}/${collection.index}`, inventory: `${hub}/${collection.inventory}`, affectedSources };
    }).filter((collection) => collection.affectedSources.length);
    // A domain lists `exclusions`, `excludedSources` and `pathSources` only when it declares them, so
    // the plan of a manifest that uses neither keeps its shape. `excludedSources` names the changed
    // files an exclusion left out, and keeps the domain listed, so a reader sees why no review is due.
    const planDomain = (domain) => {
      const { includes, exclusions, pathOnly } = sourceEntries(domain.sources);
      const included = [...changed].filter((file) => includes.some((pattern) => pathMatchesGlob(pattern, file))).sort();
      const excludedSources = included.filter((file) => excluded(exclusions, file));
      const affectedSources = [...changed].filter((file) => (included.includes(file) && !excludedSources.includes(file))
        // Any depth: a file below the depth can still add or remove a folder the entry names.
        || pathOnly.some(({ prefix }) => depthBelow(prefix, file) > 0)).sort();
      return { id: domain.id, path: `${hub}/${domain.path}`, affectedSources, status: domain.status,
        ...(exclusions.length ? { exclusions, excludedSources } : {}), ...(pathOnly.length ? { pathSources: pathOnly.map(({ entry }) => entry) } : {}) };
    };
    const plan = { version: manifest.version, hub, manifestSha256: sha256(readFileSync(path)), changed: [...changed].sort(), domains: manifest.domains.map(planDomain).filter((domain) => domain.affectedSources.length || domain.excludedSources?.length), records };
    const output = `${JSON.stringify(plan, null, 2)}\n`; if (f['--out']) atomicWrite(resolve(f['--out']), output); else process.stdout.write(output);
  }
}
