// Edits the ingress list of a cloudflared config as text, so comments and the
// rest of the file stay exactly as they were. A rule is added just before the
// first wildcard or catch-all rule, because cloudflared uses the first match.

const MARK = '# Added by Minder';

export function hasRule(yaml: string, host: string): boolean {
  return ruleLine(yaml.split('\n'), host) >= 0;
}

function ruleLine(lines: string[], host: string): number {
  const re = new RegExp(`^\\s*-\\s*hostname:\\s*["']?${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?\\s*$`);
  return lines.findIndex((l) => re.test(l));
}

export function addRule(yaml: string, host: string, service: string, note: string): string {
  const lines = yaml.split('\n');
  if (ruleLine(lines, host) >= 0) throw new Error(`The tunnel config already routes ${host}.`);
  const start = lines.findIndex((l) => /^ingress:\s*$/.test(l));
  if (start < 0) throw new Error('The tunnel config has no ingress list.');
  let insertAt = -1;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^\S/.test(line)) break; // left the ingress block
    if (/^\s*-\s*hostname:\s*["']?\*\./.test(line) || /^\s*-\s*service:/.test(line)) {
      insertAt = i;
      // Keep the comment block that describes the wildcard attached to it.
      while (insertAt - 1 > start && /^\s*#/.test(lines[insertAt - 1])) insertAt--;
      break;
    }
  }
  if (insertAt < 0) throw new Error('The ingress list has no catch-all rule to insert before.');
  lines.splice(insertAt, 0, `  ${MARK}: ${note}`, `  - hostname: ${host}`, `    service: ${service}`);
  return lines.join('\n');
}

export function removeRule(yaml: string, host: string): string {
  const lines = yaml.split('\n');
  const at = ruleLine(lines, host);
  if (at < 0) return yaml;
  let end = at + 1;
  while (end < lines.length && /^\s{4,}\S/.test(lines[end])) end++;
  let begin = at;
  if (begin > 0 && lines[begin - 1].includes(MARK)) begin--;
  lines.splice(begin, end - begin);
  return lines.join('\n');
}
