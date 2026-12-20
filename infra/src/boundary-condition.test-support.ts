// Test helpers: a permissions-boundary condition must be an ARN match, and its pattern must match the real boundary ARN.
import { expect } from 'vitest'

export const BOUNDARY_GUARDED_ACTIONS = ['iam:CreateRole', 'iam:AttachRolePolicy', 'iam:UpdateAssumeRolePolicy', 'iam:PutRolePolicy', 'iam:DeleteRolePolicy']

/** IAM-style wildcard match: `*` any run of characters, `?` one character, everything else literal. */
export function wildcardMatches(pattern: string, value: string): boolean {
  const source = [...pattern].map((c) => (c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.+^${}()|[\]\\]/g, '\\$&'))).join('')
  return new RegExp(`^${source}$`).test(value)
}

interface Statement { Action?: string | string[]; Condition?: Record<string, Record<string, unknown>> }

/** Every statement allowing a boundary-guarded action uses ArnLike on the boundary key, and its pattern matches the real boundary ARN. */
export function expectBoundaryArnLike(statements: Statement[], boundaryName: string, otherBoundaryName = 'preview-other-boundary', requireAll = true): void {
  const key = 'iam:PermissionsBoundary'
  const seen = new Set<string>()
  for (const s of statements) {
    const actions = [s.Action ?? []].flat()
    for (const action of actions.filter((a) => BOUNDARY_GUARDED_ACTIONS.includes(a))) {
      seen.add(action)
      // StringEquals / ArnEquals compare literally, so a wildcard value never matches.
      expect(s.Condition, action).toBeDefined()
      for (const op of Object.keys(s.Condition!)) expect(s.Condition![op]![key] === undefined || op === 'ArnLike', `${action} ${op}`).toBe(true)
      const pattern = s.Condition!['ArnLike']?.[key]
      expect(typeof pattern, action).toBe('string')
      expect(wildcardMatches(pattern as string, `arn:aws:iam::288497659558:policy/${boundaryName}`), action).toBe(true)
      expect(wildcardMatches(pattern as string, `arn:aws:iam::288497659558:policy/${otherBoundaryName}`), action).toBe(false)
      expect(wildcardMatches(pattern as string, `arn:aws:iam::288497659558:policy/${boundaryName}-x`), action).toBe(false)
    }
  }
  if (requireAll) expect([...seen].sort()).toEqual([...BOUNDARY_GUARDED_ACTIONS].sort())
}
