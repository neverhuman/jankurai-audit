import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Family } from './family-model.mjs';
import { lockedMembers, observeMember as composeMember } from './locked-family.mjs';

const hub = path.dirname(path.dirname(new URL(import.meta.url).pathname));
const git = (dir, ...args) => {
  const out = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  return out.stdout.trim();
};

test('every locked member is fetched from its hosted forge URL at its family.lock pin', () => {
  const family = new Family(hub);
  const members = lockedMembers(family);
  assert.equal(members.length, family.lock.repo.length);
  for (const member of members) {
    const pin = family.pins.get(member.name);
    assert.equal(member.url, `https://git.neverhuman.org/git/root/${member.name}.git`);
    assert.equal(member.commit, pin.commit);
    assert.equal(member.tag, pin.tag);
    assert.equal(member.branch, 'main');
  }
});

function upstream(fn) {
  fs.mkdirSync(path.join(hub, 'target'), { recursive: true });
  const root = fs.realpathSync(fs.mkdtempSync(path.join(hub, 'target', 'locked-family-test-')));
  try {
    const src = path.join(root, 'src');
    fs.mkdirSync(src);
    git(src, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(src, 'VERSION'), '1\n');
    git(src, 'add', 'VERSION');
    git(src, 'commit', '-q', '-m', 'one');
    const merged = git(src, 'rev-parse', 'HEAD');
    git(src, 'checkout', '-q', '-b', 'draft');
    fs.writeFileSync(path.join(src, 'VERSION'), '2\n');
    git(src, 'commit', '-q', '-am', 'draft');
    const draft = git(src, 'rev-parse', 'HEAD');
    git(src, 'tag', `ci-${merged}`, merged);
    git(src, 'tag', `ci-${draft}`, draft);
    git(src, 'checkout', '-q', 'main');
    git(src, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    git(src, 'config', 'uploadpack.allowFilter', 'true');
    fn({ root, url: `file://${src}`, merged, draft });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('a member composes at its pin with its tag and origin/main', () => {
  upstream(({ root, url, merged }) => {
    const dir = path.join(root, 'member');
    composeMember(dir, { url, branch: 'main', tag: `ci-${merged}`, commit: merged });
    assert.equal(git(dir, 'rev-parse', '--is-bare-repository'), 'true');
    assert.equal(git(dir, 'rev-parse', `refs/snapshots/tag/${merged}^{commit}`), merged);
    assert.equal(git(dir, 'show', `${merged}:VERSION`), '1');
    assert.equal(fs.existsSync(path.join(dir, 'VERSION')), false);

  });
});

test('a pin off main is refused using the fetched main', () => {
  upstream(({ root, url, draft }) => {
    assert.throws(() => composeMember(path.join(root, 'member'), { url, branch: 'main', tag: `ci-${draft}`, commit: draft }), /is not on origin\/main/);
  });
});

test('a pin the forge does not hold fails the composition', () => {
  upstream(({ root, url }) => {
    assert.throws(() => composeMember(path.join(root, 'member'), { url, branch: 'main', tag: 'ci-x', commit: 'f'.repeat(40) }), /git fetch/);
  });
});

test('a real tag that differs from the lock fails instead of being manufactured', () => {
  upstream(({ root, url, merged, draft }) => {
    assert.throws(() => composeMember(path.join(root, 'member'), { url, branch: 'main', tag: `ci-${merged}`, commit: draft }), /immutable tag.*expected/);
  });
});
test('existing evidence is retained and refused', () => {
  upstream(({ root, url, merged }) => {
    const directory = path.join(root, 'evidence'); fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, 'receipt'), 'keep');
    assert.throws(() => composeMember(directory, { url, branch: 'main', tag: `ci-${merged}`, commit: merged }), /refusing to replace/);
    assert.equal(fs.readFileSync(path.join(directory, 'receipt'), 'utf8'), 'keep');
  });
});

test('repeated runs reuse objects and refs but observe moved remote tags and main', () => {
  upstream(({ root, url, merged, draft }) => {
    const dir = path.join(root, 'member');
    const member = { url, branch: 'main', tag: `ci-${merged}`, commit: merged };
    composeMember(dir, member);
    const refs = git(dir, 'show-ref');
    const objects = git(dir, 'count-objects', '-v');
    for (let i = 0; i < 4; i++) composeMember(dir, member);
    assert.equal(git(dir, 'show-ref'), refs);
    assert.equal(git(dir, 'count-objects', '-v'), objects);
    const src = path.join(root, 'src');
    git(src, 'tag', '-f', member.tag, draft);
    assert.throws(() => composeMember(dir, member), /immutable tag.*expected/);
    git(src, 'tag', '-f', member.tag, merged);
    git(src, 'checkout', '--orphan', 'replacement');
    git(src, 'commit', '-q', '-am', 'unrelated main');
    git(src, 'branch', '-f', 'main', 'HEAD');
    assert.throws(() => composeMember(dir, member), /is not on origin\/main/);
    assert.equal(git(dir, 'show', `${merged}:VERSION`), '1');
    assert.equal(git(dir, 'show', `${draft}:VERSION`), '2');
  });
});

test('concurrent initial fetches share a store without sharing mutable refs', () => {
  upstream(({ root, url, merged }) => {
    const dir = path.join(root, 'shared');
    const member = { url, branch: 'main', tag: `ci-${merged}`, commit: merged };
    const code = `import { observeMember as composeMember } from ${JSON.stringify(new URL('./locked-family.mjs', import.meta.url).href)};
      composeMember(process.argv[1], JSON.parse(process.argv[2]));`;
    const result = spawnSync('bash', ['-c',
      '"$@" & a=$!; "$@" & b=$!; wait "$a"; x=$?; wait "$b"; y=$?; test "$x" = 0 && test "$y" = 0',
      'concurrent', process.execPath, '--input-type=module', '-e', code, dir, JSON.stringify(member)], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(git(dir, 'for-each-ref', '--format=%(refname)').split('\n').length, 2);
  });
});
