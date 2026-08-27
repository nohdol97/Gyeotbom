import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';

const roots = ['src', 'test', 'e2e', 'scripts', 'docs'];
const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);
const files = roots.flatMap(walk).concat(['README.md', '.env.example', 'playwright.config.js']);
const failures = [];
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  if (['.js', '.md'].includes(extname(file)) && /\bTODO\b|\bFIXME\b|console\.(?:log|error|warn|info|debug|trace|dir|table)\(/.test(text)) failures.push(`${file}: 임시 표식 또는 console.log`);
  if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|(?:AKIA|ASIA)[A-Z0-9]{16}/.test(text)) failures.push(`${file}: 비밀값 패턴`);
  if (extname(file) === '.md') for (const match of text.matchAll(/\[[^\]]+\]\(([^)#]+)(?:#[^)]+)?\)/g)) {
    const target = match[1]; if (!target.startsWith('http') && !target.startsWith('mailto:') && !existsSync(resolve(dirname(file), target))) failures.push(`${file}: 깨진 링크 ${target}`);
  }
}
if (failures.length) { process.stderr.write(`Lint failure:\n${failures.join('\n')}\n`); process.exit(1); }
process.stdout.write(`lint: ${files.length} source/test/doc files; no placeholder, console, secret pattern, or broken local link found\n`);
