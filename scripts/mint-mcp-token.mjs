import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const ITERATIONS = 100_000;

function base64Url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

const rawBytes = crypto.randomBytes(32);
const plaintextToken = `wt_mcp_${base64Url(rawBytes)}`;
const salt = crypto.randomBytes(16);
const derived = crypto.pbkdf2Sync(plaintextToken, salt, ITERATIONS, 32, 'sha256');
const encodedHash = `pbkdf2_sha256$${ITERATIONS}$${base64Url(salt)}$${base64Url(derived)}`;

// Copy plaintext token directly to Windows clipboard without ever printing it to stdout/logs.
if (process.platform === 'win32') {
  const clip = spawnSync('clip.exe', [], { input: plaintextToken, encoding: 'utf8' });
  if (clip.status !== 0) {
    console.error('Failed to copy token to Windows clipboard via clip.exe.');
    process.exit(1);
  }
  console.log('New static MCP bearer token copied to Windows clipboard (not printed).');
  console.log('Paste it into your password manager now, then clear your clipboard.');
} else {
  console.error('Clipboard delivery via clip.exe is only configured for Windows.');
  process.exit(1);
}

const applyToCloudflare = process.argv.includes('--apply');
if (applyToCloudflare) {
  console.log('Uploading MCP_BEARER_TOKEN_HASH to Cloudflare Pages project warranty-tracker...');
  const res = spawnSync(
    'npx',
    ['wrangler', 'pages', 'secret', 'put', 'MCP_BEARER_TOKEN_HASH', '--project-name', 'warranty-tracker'],
    { input: `${encodedHash}\n`, stdio: ['pipe', 'inherit', 'inherit'], shell: true }
  );
  if (res.status !== 0) {
    console.error('Failed to upload MCP_BEARER_TOKEN_HASH to Cloudflare Pages.');
    process.exit(1);
  }
  console.log('MCP_BEARER_TOKEN_HASH updated in Cloudflare Pages.');
} else {
  console.log('\nHash (safe to store in Cloudflare Pages secret MCP_BEARER_TOKEN_HASH):');
  console.log(encodedHash);
  console.log('\nTo upload directly to Cloudflare Pages, re-run with: npm run mcp:mint-token -- --apply');
}
