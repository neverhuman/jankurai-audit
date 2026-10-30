// Prove the committed hub lock against freshly fetched forge objects. Bare
// object stores have no working copies; all evidence stays in the lane target/.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import TOML from '@iarna/toml';
import { Family } from './family-model.mjs';
import { ObjectView, objectGit as git } from './family-object-view.mjs';
import { validateAuditorPin } from './auditor-pin.mjs';
import { validateVendoredTrust } from './vendored-trust.mjs';
import { validateTree } from './family-tree-validation.mjs';

export function lockedMembers(family) {
  return family.components().map(repo => {
    const pin = family.pins.get(repo.name);
    if (!pin) throw new Error(`${repo.name}: no family.lock pin`);
    return { name: repo.name, path: repo.path, url: repo.hosted, branch: repo.default_branch, tag: pin.tag, commit: pin.commit };
  });
}

// Stores are append-only custody: never gc/prune old objects or remove old run
// directories here. Repeated observations share objects and snapshot refs.
export function observeMember(directory, { url, branch, tag, commit }) {
  for (let current = path.resolve(directory);; current = path.dirname(current)) {
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw new Error(`symlink object store: ${current}`);
    if (path.dirname(current) === current) break;
  }
  fs.mkdirSync(path.dirname(directory), { recursive: true });
  for (const ref of [`refs/heads/${branch}`, `refs/tags/${tag}`]) git(path.dirname(directory), ['check-ref-format', ref]);
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('expected an exact locked commit');
  fs.mkdirSync(path.dirname(directory), { recursive: true });
  if (!fs.existsSync(directory)) {
    const staging = fs.mkdtempSync(`${directory}.init-`);
    git(staging, ['init', '-q', '--bare']);
    try { fs.renameSync(staging, directory); }
    catch (error) {
      // Only our freshly initialized, never fetched empty store is disposable.
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
      fs.rmSync(staging, { recursive: true });
    }
  }
  if (fs.lstatSync(directory).isSymbolicLink() || !fs.existsSync(path.join(directory, 'HEAD')) || git(directory, ['rev-parse', '--is-bare-repository']) !== 'true') {
    throw new Error(`refusing to replace existing object evidence: ${directory}`);
  }
  const observation = `refs/observations/${randomUUID()}`;
  // Private refs and no FETCH_HEAD: concurrent runs cannot replace our proof.
  // Failed observations remain reachable for diagnosis, including tag mismatch.
  git(directory, ['fetch', '--no-auto-maintenance', '-q', '--no-tags', '--no-write-fetch-head', url,
    `refs/heads/${branch}:${observation}/main`, `refs/tags/${tag}:${observation}/tag`]);
  const tagObject = git(directory, ['rev-parse', `${observation}/tag`]);
  const resolved = git(directory, ['rev-parse', `${observation}/tag^{commit}`]);
  const main = git(directory, ['rev-parse', `${observation}/main`]);
  // Coalesce identical observations; retain annotated tag identity as well as
  // its peeled commit. These content-addressed refs never change their value.
  for (const [kind, oid] of [['tag', tagObject], ['main', main]]) {
    git(directory, ['update-ref', `refs/snapshots/${kind}/${oid}`, oid]);
  }
  git(directory, ['update-ref', '-d', `${observation}/main`, main]);
  git(directory, ['update-ref', '-d', `${observation}/tag`, tagObject]);
  if (resolved !== commit) throw new Error(`immutable tag ${tag} resolves to ${resolved}, expected ${commit}`);
  if (git(directory, ['merge-base', '--is-ancestor', commit, main], { allowFailure: true }) === null) {
    throw new Error(`pin ${commit} is not on origin/${branch} (${main})`);
  }
  return { directory, commit, main, tagObject };
}

// Release exports own a fresh store and retain their existing named-ref API.
export function composeMember(directory, member) {
  if (fs.existsSync(directory)) throw new Error(`refusing to replace existing object evidence: ${directory}`);
  const fetched = observeMember(directory, member);
  git(directory, ['update-ref', `refs/tags/${member.tag}`, fetched.tagObject]);
  git(directory, ['update-ref', `refs/remotes/origin/${member.branch}`, fetched.main]);
  return fetched;
}

export function composeLockedFamily(hub, work, stores = path.join(path.dirname(work), 'objects')) {
  if (fs.existsSync(work)) throw new Error(`refusing to replace existing evidence: ${work}`);
  fs.mkdirSync(work, { recursive: true });
  const head = git(hub, ['rev-parse', 'HEAD']);
  const io = new ObjectView();
  io.add(hub, hub, head);
  const family = Object.create(Family.prototype);
  Object.assign(family, { hub, root: path.dirname(hub),
    manifest: TOML.parse(io.readFileSync(path.join(hub, 'repos.manifest.toml'), 'utf8')),
    lock: TOML.parse(io.readFileSync(path.join(hub, 'family.lock'), 'utf8')) });
  family.repos = family.manifest.repo;
  family.pins = new Map(family.lock.repo.map(pin => [pin.repo, pin]));
  family.validate();
  family.existing = repo => io.trees.has(family.path(repo));
  const evidence = [];
  for (const member of lockedMembers(family)) {
    const fetched = observeMember(path.join(stores, `${member.name}-${createHash('sha256').update(member.url).digest('hex')}.git`), member);
    io.add(path.join(family.root, member.path), fetched.directory, member.commit);
    evidence.push({ ...member, ...fetched });
    fs.writeFileSync(path.join(work, 'observed.json'), JSON.stringify({ hub: head, members: evidence }, null, 2) + '\n');
  }
  return { head, family, io, evidence };
}

export function validateLockedFamily({ family, io }) {
  TOML.parse(io.readFileSync(path.join(family.hub, 'Cargo.lock'), 'utf8'));
  validateAuditorPin(family, { io });
  validateVendoredTrust(family, { io });
  for (const repo of family.repos) {
    const directory = family.path(repo);
    if (!family.existing(repo)) throw new Error(`missing component: ${repo.name}`);
    validateTree(directory, { io, tracked: io.tracked(directory) });
    for (const required of ['AGENTS.md', 'SPLIT.md', 'agent/owner-map.json', 'agent/test-map.json', 'agent/generated-zones.toml', 'scripts/ci-local.sh', 'ops/ci/required.sh']) {
      if (!io.existsSync(path.join(directory, required))) throw new Error(`${repo.name}: missing ${required}`);
    }
  }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const hub = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  let work;
  try {
    const parent = path.join(hub, 'target', 'locked-family');
    fs.mkdirSync(parent, { recursive: true });
    // Reserve a new evidence name without deleting any earlier checkout/report.
    work = path.join(parent, `run-${randomUUID()}`);
    const result = composeLockedFamily(hub, work);
    validateLockedFamily(result);
    fs.writeFileSync(path.join(work, 'verified.json'), JSON.stringify({ hub: result.head, members: result.evidence }, null, 2) + '\n');
    console.log(`locked-family: immutable tags, main ancestry, metadata and trust verified for hub ${result.head}`);
  } catch (error) {
    if (work && fs.existsSync(work)) fs.writeFileSync(path.join(work, 'failed.json'), JSON.stringify({ error: error.message }) + '\n');
    console.error(`locked-family: ${error.message}`); process.exitCode = 1; }
}
