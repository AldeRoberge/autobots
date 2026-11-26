// Gives git a commit identity for the whole test run. CI machines have no global identity, and the
// runner's own git calls read process.env when src/git.ts loads, so this must run before any src import.
const identity = { GIT_AUTHOR_NAME: 'autobots-test', GIT_AUTHOR_EMAIL: 'test@localhost', GIT_COMMITTER_NAME: 'autobots-test', GIT_COMMITTER_EMAIL: 'test@localhost' };
for (const [k, v] of Object.entries(identity)) process.env[k] ??= v;
