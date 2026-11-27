export function parseBootstrapFlag(value: unknown): boolean {
  if (value === true || value === 'true') return true
  return false
}
