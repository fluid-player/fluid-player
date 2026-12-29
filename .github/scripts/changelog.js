// Adds the release entry to CHANGELOG.md from the pull requests merged since the previous tag,
// and writes the same entries as GitHub release notes.
//
// Usage: node .github/scripts/changelog.js <version> <release-notes-file>
const fs = require('fs');
const { execFileSync } = require('child_process');

const [version, notesFile] = process.argv.slice(2);

if (!version || !notesFile) {
    console.error('Usage: node .github/scripts/changelog.js <version> <release-notes-file>');
    process.exit(1);
}

const repo = process.env.GITHUB_REPOSITORY || 'fluid-player/fluid-player';
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8' }).trim();

const previousTag = run('git', ['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*']);

// PRs that only touch these paths don't change what users get, so they stay out of the changelog
const isInternal = file => /^(e2e|test|\.github)\/|^playwright\.config\.ts$/.test(file);

// Merge commits ("Merge pull request #123 from ...") and squash merges ("Title (#123)") on the release branch
const pullNumbers = run('git', ['log', '--first-parent', '--format=%H %s', `${previousTag}..HEAD`])
    .split('\n')
    .filter(Boolean)
    .map(line => {
        const [, commit, subject] = line.match(/^(\S+) (.*)$/);
        const [, number] = subject.match(/^Merge pull request #(\d+)/) || subject.match(/\(#(\d+)\)$/) || [];

        return { commit, number: Number(number) };
    })
    .filter(({ number }) => number)
    .filter(({ commit, number }) => {
        const files = run('git', ['diff', '--name-only', `${commit}^1`, commit]).split('\n');
        const skip = files.every(isInternal);

        if (skip) {
            console.log(`Skipping #${number}, it only changes tests or CI`);
        }

        return !skip;
    })
    .map(({ number }) => number)
    .sort((a, b) => a - b);

// This is an open-source project, so Jira keys stay out of the changelog,
// along with "[GitHub_123]" issue markers and conventional commit prefixes
const cleanTitle = title => title
    .replace(/^\s*\[?[A-Z][A-Z0-9]+-\d+\]?[\s:]*/, '')
    .replace(/^\[github_\d+\]\s*/i, '')
    .replace(/^(feat|fix|chore|docs|refactor|perf|test|build|ci|style)(\([^)]*\))?!?:\s*/i, '')
    .trim();

const seenTitles = new Set();
const entries = [];

for (const number of pullNumbers) {
    const title = cleanTitle(run('gh', ['pr', 'view', String(number), '--repo', repo, '--json', 'title', '--jq', '.title']));

    // Follow-up PRs for the same ticket reuse its title, list the change only once
    if (seenTitles.has(title.toLowerCase())) {
        continue;
    }

    seenTitles.add(title.toLowerCase());
    entries.push(`* [Pull #${number}](https://github.com/${repo}/pull/${number}) ${title}`);
}

if (!entries.length) {
    console.error(`No user-facing pull requests merged since ${previousTag}, nothing to release.`);
    process.exit(1);
}

const header = '# CHANGELOG\n\n';
const changelog = fs.readFileSync('CHANGELOG.md', 'utf8');

if (!changelog.startsWith(header)) {
    console.error('CHANGELOG.md does not start with the expected "# CHANGELOG" header.');
    process.exit(1);
}

const date = new Date().toISOString().slice(0, 10);
const entry = `## ${version} (${date})\n${entries.join('\n')}\n\n`;

fs.writeFileSync('CHANGELOG.md', header + entry + changelog.slice(header.length));
fs.writeFileSync(notesFile, `${entries.join('\n')}\n\n**Full Changelog**: https://github.com/${repo}/compare/${previousTag}...v${version}\n`);

console.log(`Changes since ${previousTag}:\n${entries.join('\n')}`);
