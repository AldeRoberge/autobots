// Runs before "npm start", "npm run up" and "npm run onboard". Plain JavaScript on purpose: autobots itself is
// TypeScript that Node runs directly, so an older Node fails on it with a confusing syntax error instead of this.
const MIN = [22, 18, 0];
const have = process.versions.node.split('.').map(Number);
const ok = have[0] !== MIN[0] ? have[0] > MIN[0] : have[1] !== MIN[1] ? have[1] > MIN[1] : have[2] >= MIN[2];
if (!ok) {
  const how = process.platform === 'win32' ? 'winget install OpenJS.NodeJS.LTS' : process.platform === 'darwin' ? 'brew install node' : 'nvm install --lts   (or see https://nodejs.org/en/download)';
  console.error(`\nautobots needs Node ${MIN.join('.')} or newer, and this is Node ${process.versions.node}.`);
  console.error(`Install a newer Node (${how}), open a new terminal, and try again.\n`);
  process.exit(1);
}
