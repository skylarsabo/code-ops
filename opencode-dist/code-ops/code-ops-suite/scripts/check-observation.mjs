// @ts-check
import { spawnSync } from 'node:child_process';
import {
  closeSync, fstatSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkedPath, digestJson, sha256 } from './context-index-lib.mjs';

const RUN_PROOF = fileURLToPath(new URL('./run-proof.mjs', import.meta.url));
const SOURCE_ID = /^obs-[0-9a-f]{64}$/;
const RECEIPT_ID = 'RCPT-001';
const METADATA_TIMEOUT = 10_000;
const MAX_RECEIPT_BYTES = 4 * 1024 * 1024;

/** @typedef {{ argv: string[], failExit?: number }} Command */
/** @typedef {{ id: string, commands?: Record<string, Command>, staleSources?: string[] }} Criterion */
/** @typedef {{ runId: string, head: string, context: { snapshotId: string } }} Contract */
/** @typedef {{ root: string, contractPath: string, contract: Contract, criterion: Criterion, check: string }} Binding */

/** @param {unknown} spec @returns {spec is Command} */
export function validCommand(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)
    || Object.keys(spec).some(key => key !== 'argv' && key !== 'failExit')
    || !('argv' in spec) || !Array.isArray(spec.argv) || typeof spec.argv[0] !== 'string' || !spec.argv[0].trim()
    || [...spec.argv].some(token => typeof token !== 'string' || /[\p{Cc}|]/u.test(token))) return false;
  return !('failExit' in spec) || (typeof spec.failExit === 'number' && Number.isInteger(spec.failExit)
    && spec.failExit >= 1 && spec.failExit <= 125);
}

/** @param {Criterion} criterion @param {string} check @returns {Command | undefined} */
function commandFor(criterion, check) {
  const command = criterion.commands && Object.hasOwn(criterion.commands, check) ? criterion.commands[check] : undefined;
  return validCommand(command) ? command : undefined;
}

/** @param {string} root @param {string} file @returns {string} */
function repoPath(root, file) {
  if (typeof file !== 'string' || file.split(/[\\/]/).includes('..')) throw new Error('Unsafe observation path');
  const path = relative(root, resolve(root, file)).split(sep).join('/');
  if (!path || isAbsolute(path) || path === '..' || path.startsWith('../')
    || /[:*?"<>|\x00-\x1f\x7f]/.test(path) || path.split('/').some(part => /[. ]$/.test(part))) {
    throw new Error('Unsafe observation path');
  }
  return path;
}

/** @param {string} root @param {string} path @param {'directory' | 'file'} kind @param {boolean} [create] */
function checkedEntry(root, path, kind, create = false) {
  const absolute = checkedPath(root, path);
  const parts = path.split('/');
  let entry = root;
  for (const [index, part] of parts.entries()) {
    entry = join(entry, part);
    const last = index === parts.length - 1;
    if (last && create) {
      try { mkdirSync(entry, { mode: 0o700 }); }
      catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error; }
    }
    const stat = lstatSync(entry);
    if (stat.isSymbolicLink() || !(last && kind === 'file' ? stat.isFile() : stat.isDirectory())) {
      throw new Error('Unsafe observation entry');
    }
  }
  return absolute;
}

/** @param {string} root @param {string} path */
function requireIgnored(root, path) {
  const result = spawnSync('git', ['check-ignore', '-q', '--', `${path}/`], {
    cwd: root, stdio: 'ignore', timeout: METADATA_TIMEOUT,
  });
  if (result.status !== 0) throw new Error('Observations require an ignored run directory');
}

/** @param {string} root @param {string} contractPath @param {boolean} create */
function observationDirectory(root, contractPath, create) {
  const contract = repoPath(root, contractPath);
  checkedEntry(root, contract, 'file');
  const directory = repoPath(root, dirname(resolve(root, contract)));
  requireIgnored(root, directory);
  return checkedEntry(root, `${directory}/observations`, 'directory', create);
}

/** @param {string} file */
function readReceipt(file) {
  const handle = openSync(file, 'r');
  try {
    const stat = fstatSync(handle);
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_RECEIPT_BYTES) throw new Error('Invalid observation receipt');
    const bytes = Buffer.alloc(stat.size + 1);
    const count = readSync(handle, bytes);
    if (count !== stat.size) throw new Error('Observation receipt changed while reading');
    const receipt = bytes.subarray(0, count);
    const rows = receipt.toString('utf8').match(/^\s*\|\s*RCPT-/gm);
    if (rows?.length !== 1) throw new Error('Expected one observation receipt');
    return receipt;
  } finally { closeSync(handle); }
}

/** @param {Binding} binding @param {Buffer} receipt */
function observationId({ contract, criterion, check }, receipt) {
  const { runId, head, context } = contract;
  // The audit changes acceptance, not the original observation or its unaffected siblings.
  const { staleSources, ...requirement } = criterion;
  return `obs-${digestJson({ runId, head, snapshotId: context.snapshotId, criterion: requirement, check, receiptSha256: sha256(receipt) })}`;
}

/** @param {string} root @param {string} file @param {string} head @param {number} exit @param {Command} command */
function matchesReceipt(root, file, head, exit, command) {
  return spawnSync(process.execPath, [RUN_PROOF, 'match', file, '--only', RECEIPT_ID,
    '--head', head, '--exit', String(exit), '--', ...command.argv], {
    cwd: root, stdio: 'ignore', timeout: METADATA_TIMEOUT,
  }).status === 0;
}

/** @param {number} output */
function wasSignaled(output) {
  // The receipt format folds signals into exit 1. The wrapper's final message preserves that distinction.
  const size = fstatSync(output).size;
  const tail = Buffer.alloc(Math.min(size, 128 * 1024));
  const count = readSync(output, tail, 0, tail.length, size - tail.length);
  return /\(run-proof\) command killed by SIG[A-Z0-9]+ /.test(tail.toString('utf8', 0, count));
}

/** @param {Binding & { argv: string[], verify: () => void }} options */
export function observe(options) {
  const { contractPath, contract, criterion, check, argv, verify } = options;
  const root = resolve(options.root);
  const command = commandFor(criterion, check);
  if (!command || !Array.isArray(argv) || argv.length !== command.argv.length
    || !command.argv.every((token, index) => token === argv[index])) throw new Error('Observation command does not match the contract');

  try {
    const directory = observationDirectory(root, contractPath, true);
    const staging = mkdtempSync(join(directory, '.record-'));
    try {
      const path = join(staging, 'RECEIPT.md');
      const output = openSync(join(staging, 'stderr'), 'wx+', 0o600);
      let exit, signaled;
      try {
        const result = spawnSync(process.execPath, [RUN_PROOF, 'record', '--receipts', path, '--', ...command.argv], {
          cwd: root, stdio: ['inherit', 'ignore', output],
        });
        exit = result.status ?? 127;
        signaled = exit === 1 && wasSignaled(output);
      } finally { closeSync(output); }
      try { verify(); }
      catch { throw new Error('Observation snapshot verification failed'); }

      const verdict = !signaled && exit === 0 ? 'PASS' : !signaled && exit === command.failExit ? 'FAIL' : 'UNKNOWN';
      const unknown = { sourceId: null, exit, verdict: 'UNKNOWN' };
      if (verdict === 'UNKNOWN') return unknown;
      const receiptPath = checkedEntry(root, repoPath(root, path), 'file');
      const receipt = readReceipt(receiptPath);
      if (!matchesReceipt(root, receiptPath, contract.head, exit, command)) return unknown;
      const sourceId = observationId(options, receipt);
      linkSync(path, join(observationDirectory(root, contractPath, false), `${sourceId}.md`));
      return { sourceId, exit, verdict };
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'Observation snapshot verification failed') throw error;
    throw new Error('Could not record check observation');
  }
}

/** @param {Binding & { sourceId: string, verdict: string }} options */
export function matchesObservation(options) {
  try {
    const { contractPath, contract, criterion, check, sourceId, verdict } = options;
    if (typeof sourceId !== 'string' || !SOURCE_ID.test(sourceId)) return false;
    const command = commandFor(criterion, check);
    const exit = verdict === 'PASS' ? 0 : verdict === 'FAIL' ? command?.failExit : undefined;
    if (!command || exit === undefined) return false;

    const root = resolve(options.root);
    const directory = observationDirectory(root, contractPath, false);
    const path = repoPath(root, join(directory, `${sourceId}.md`));
    const file = checkedEntry(root, path, 'file');
    const receipt = readReceipt(file);
    return observationId(options, receipt) === sourceId
      && matchesReceipt(root, file, contract.head, exit, command)
      && receipt.equals(readReceipt(checkedEntry(root, path, 'file')));
  } catch { return false; }
}
