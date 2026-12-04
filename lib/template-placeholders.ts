const PLACEHOLDER_RE = /\{(\w+)\}/g

export function detectPlaceholders(template: string): string[] {
  const matches: string[] = []
  let m: RegExpExecArray | null
  while ((m = PLACEHOLDER_RE.exec(template)) !== null) {
    if (!matches.includes(m[1])) matches.push(m[1])
  }
  return matches
}

export function applyPlaceholders(
  template: string,
  values: Record<string, string | null | undefined>
): string {
  return template.replace(PLACEHOLDER_RE, (_, key: string) => {
    const v = values[key]
    return v != null ? v : `{${key}}`
  })
}
