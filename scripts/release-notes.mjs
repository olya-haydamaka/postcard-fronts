// Publishes the release notes (src/news/notes.json) on GitHub, in English: one release per note, tagged on the commit
// that brought its version. A note that has its release is left alone. CI runs this after a deploy.
//   node scripts/release-notes.mjs --dry-run   shows the releases, publishes nothing
//   node scripts/release-notes.mjs             needs GITHUB_TOKEN, one that may write to the repository's contents
// GitHub never lets a workflow's own token tag a commit whose workflow files differ from the default branch's. For a
// note like that, run this with a token of your own that has the `workflow` scope.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const pkg = JSON.parse(read('package.json'));
const token = process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY ?? /github\.com\/(.+?)(?:\.git)?$/.exec(pkg.repository.url)[1];
const api = `${process.env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${repo}/releases`;

/** The commit that brought a version: the first whose package.json names it. */
function commitOf(version) {
  const search = ['log', '--reverse', '--format=%H', `-S"version": "${version}"`, '--', 'package.json'];
  return execFileSync('git', search, { cwd: fileURLToPath(root), encoding: 'utf8' }).split('\n')[0];
}

const entryOf = (version) =>
  readdirSync(new URL('changelog/', root)).find((f) =>
    read(`changelog/${f}`).split(/\r?\n/).includes(`**Version:** ${version}`),
  );

function release({ version, date, en }) {
  const day = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(date));
  const entry = `https://github.com/${repo}/blob/v${version}/changelog/${entryOf(version)}`;
  return {
    tag_name: `v${version}`,
    target_commitish: commitOf(version),
    name: `${version}: ${en.title}`,
    body: [...en.text, `${day} · [What changed, and why](${entry}) · [Open the tool](${pkg.homepage})`].join('\n\n'),
    // By version, not by the order they are published in.
    make_latest: 'legacy',
  };
}

/** GitHub's answer; null when it has nothing at that address. */
async function github(path, body) {
  const res = await fetch(api + path, {
    method: body ? 'POST' : 'GET',
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
    body: body && JSON.stringify(body),
  });
  if (res.ok) return res.json();
  if (res.status === 404 && !body) return null;
  throw new Error(`GitHub answered ${res.status}: ${await res.text()}`);
}

async function publish(note) {
  const r = release(note);
  if (!r.target_commitish) throw new Error('no commit has this version (a shallow clone has only the last one)');
  return (await github('', r)).html_url;
}

const notes = JSON.parse(read('src/news/notes.json')).reverse();
if (process.argv.includes('--dry-run')) {
  for (const r of notes.map(release)) {
    console.log(`${r.tag_name} on ${r.target_commitish || 'a commit still to come'}\n${r.name}\n\n${r.body}\n`);
  }
} else if (!token) {
  console.error('GITHUB_TOKEN is not set. To only see the releases, add --dry-run.');
  process.exitCode = 1;
} else {
  for (const note of notes) {
    const tag = `v${note.version}`;
    try {
      const before = await github(`/tags/${tag}`);
      console.log(`${tag}: ${before ? 'published before' : await publish(note)}`);
    } catch (err) {
      // The others may still go through.
      console.error(`${tag}: not published. ${err.message}`);
      process.exitCode = 1;
    }
  }
}
