// Secrets never reach the browser. These helpers hide values that look like
// credentials in argument lists and free text (logs, command output).

export const HIDDEN = '‹hidden›';

const SECRET_NAME = /(token|secret|passw(or)?d|api[-_]?key|apikey|auth|credential|private[-_]?key|session[-_]?key|cookie)/i;

function looksLikePath(value: string): boolean {
  return value.startsWith('/') || value.startsWith('~/') || value.startsWith('./');
}

// A long run of token characters with mixed classes, such as a JWT, an API key,
// or base64 blob. Paths, URLs and plain words do not match.
export function looksLikeSecretValue(value: string): boolean {
  if (value.length < 32 || looksLikePath(value) || /^https?:\/\//.test(value)) return false;
  if (/^eyJ[\w-]+\.[\w-]+\.[\w-]*$/.test(value)) return true;
  if (!/^[A-Za-z0-9_\-+/=.]+$/.test(value)) return false;
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/].filter((re) => re.test(value)).length;
  return classes >= 3 || (classes >= 2 && value.length >= 40 && !/^[a-f0-9-]+$/.test(value));
}

export function redactArgs(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const prev = i > 0 ? args[i - 1] : '';
    const eq = arg.match(/^(--?[\w.-]+)=(.*)$/);
    if (eq && SECRET_NAME.test(eq[1]) && !looksLikePath(eq[2])) {
      out.push(`${eq[1]}=${HIDDEN}`);
      continue;
    }
    if (/^--?[\w.-]+$/.test(prev) && SECRET_NAME.test(prev) && !arg.startsWith('-') && !looksLikePath(arg)) {
      out.push(HIDDEN);
      continue;
    }
    out.push(looksLikeSecretValue(arg) ? HIDDEN : redactText(arg));
  }
  return out;
}

const ASSIGNMENT = new RegExp(
  String.raw`\b([\w.-]*(?:token|secret|passw(?:or)?d|api[-_]?key|apikey|credential|private[-_]?key)[\w.-]*)(\s*[:=]\s*|\s+)("[^"]*"|'[^']*'|[^\s,;&"']+)`,
  'gi',
);

export function redactText(text: string): string {
  return text
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, `$1 ${HIDDEN}`)
    .replace(/eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, HIDDEN)
    .replace(/\b(postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?|amqp):\/\/([^:/\s@]+):([^@\s]+)@/gi, `$1://$2:${HIDDEN}@`)
    .replace(ASSIGNMENT, (match, name: string, sep: string, value: string) => {
      if (looksLikePath(value.replace(/^["']|["']$/g, ''))) return match;
      if (sep.trim() === '' && !looksLikeSecretValue(value)) return match;
      return `${name}${sep}${HIDDEN}`;
    });
}
