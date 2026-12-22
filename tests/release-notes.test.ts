import { execFile, execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/** scripts/release-notes.mjs, run for real in a small repository of its own, against a stand-in for GitHub. */
let dir = '';
let server: Server;
/** The commit of each version. */
const commits: Record<string, string> = {};
/** What GitHub has, what it refuses, and the releases it was sent. */
let published: string[] = [];
let refused: string[] = [];
let sent: Record<string, string>[] = [];

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd: dir,
    encoding: 'utf8',
  });
const note = (version: string, date: string) => ({ version, date, en: { title: `Title ${version}`, text: ['One.', 'Two.'] } });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'release-notes-'));
  for (const d of ['scripts', 'src/news', 'changelog']) mkdirSync(join(dir, d), { recursive: true });
  copyFileSync(fileURLToPath(new URL('../scripts/release-notes.mjs', import.meta.url)), join(dir, 'scripts/release-notes.mjs'));
  const notes = [note('2.0.0', '2027-02-01'), note('1.1.0', '2027-01-09'), note('1.0.0', '2027-01-02')];
  writeFileSync(join(dir, 'src/news/notes.json'), JSON.stringify(notes));
  git('init', '-q');
  // 1.0.1 and 2.0.1 have no note. The last one is the commit being deployed.
  for (const version of ['1.0.0', '1.0.1', '1.1.0', '2.0.0', '2.0.1']) {
    const pkg = { version, homepage: 'https://tool.example', repository: { url: 'git+https://github.com/o/r.git' } };
    writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
    writeFileSync(join(dir, `changelog/${version}-entry.md`), `# Entry\n\n**Version:** ${version}\n`);
    git('add', '.');
    git('commit', '-q', '-m', version);
    commits[version] = git('rev-parse', 'HEAD').trim();
  }
  server = createServer((req, res) => {
    const answer = (status: number, body: unknown) => res.writeHead(status).end(JSON.stringify(body));
    if (req.headers.authorization !== 'Bearer secret') return answer(401, { message: 'Bad credentials' });
    if (req.method === 'GET') {
      const tag = /^\/repos\/o\/r\/releases\/tags\/(.+)$/.exec(req.url ?? '')?.[1] ?? '';
      return published.includes(tag) ? answer(200, { tag_name: tag }) : answer(404, { message: 'Not Found' });
    }
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    return req.on('end', () => {
      const release = JSON.parse(body) as Record<string, string>;
      if (refused.includes(release.tag_name)) return answer(403, { message: 'Resource not accessible by integration' });
      sent.push(release);
      return answer(201, { html_url: `https://github.com/o/r/releases/tag/${release.tag_name}` });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
});
afterAll(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
beforeEach(() => {
  published = [];
  refused = [];
  sent = [];
});

function run(token = 'secret', ...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const env = { ...process.env, GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  delete (env as Record<string, unknown>).GITHUB_REPOSITORY; // set in CI; the package's own is meant here
  return new Promise((resolve) => {
    execFile(process.execPath, ['scripts/release-notes.mjs', ...args], { cwd: dir, env: { ...env, GITHUB_TOKEN: token } }, (e, out, err) =>
      resolve({ code: typeof e?.code === 'number' ? e.code : 0, out, err }),
    );
  });
}

describe('publishing the release notes on GitHub', () => {
  it('publishes the ones not there yet, oldest first, each on the commit of its version', async () => {
    published = ['v1.0.0'];
    const { code, out } = await run();
    expect(code).toBe(0);
    expect(out).toContain('v1.0.0: published before');
    expect(sent).toEqual([
      {
        tag_name: 'v1.1.0',
        target_commitish: commits['1.1.0'],
        name: '1.1.0: Title 1.1.0',
        body: [
          'One.',
          'Two.',
          '9 January 2027 · [What changed, and why](https://github.com/o/r/blob/v1.1.0/changelog/1.1.0-entry.md) · [Open the tool](https://tool.example)',
        ].join('\n\n'),
        make_latest: 'legacy',
      },
      expect.objectContaining({ tag_name: 'v2.0.0', target_commitish: commits['2.0.0'] }),
    ]);
  });

  it('sends nothing when all are there, nor in a dry run', async () => {
    const dry = await run('', '--dry-run');
    expect(dry.code).toBe(0);
    expect(dry.out).toContain(`v2.0.0 on ${commits['2.0.0']}`);
    published = ['v1.0.0', 'v1.1.0', 'v2.0.0'];
    expect((await run()).code).toBe(0);
    expect(sent).toEqual([]);
  });

  it('fails when GitHub refuses one, says why, and still publishes the others', async () => {
    refused = ['v1.1.0'];
    const { code, err } = await run();
    expect(code).toBe(1);
    expect(err).toMatch(/v1\.1\.0: not published\. GitHub answered 403.*not accessible/);
    expect(sent.map((r) => r.tag_name)).toEqual(['v1.0.0', 'v2.0.0']);
  });

  it('fails without a token, and with a wrong one', async () => {
    expect(await run('')).toMatchObject({ code: 1, err: expect.stringContaining('GITHUB_TOKEN is not set') });
    expect(await run('wrong')).toMatchObject({ code: 1, err: expect.stringContaining('401') });
    expect(sent).toEqual([]);
  });
});
