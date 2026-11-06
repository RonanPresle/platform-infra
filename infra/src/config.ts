import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import JSON5 from 'json5'
import type { z } from 'zod'
import { deepMerge } from './deep-merge.ts'

export const ENVIRONMENTS = ['dev'] as const
export type Environment = (typeof ENVIRONMENTS)[number]

function readJson5(path: string): Record<string, unknown> {
  return JSON5.parse(readFileSync(path, 'utf8'))
}

export function loadConfig<S extends z.ZodType<object>>(
  env: string | undefined,
  configDir: string,
  schema: S,
): z.infer<S> & { env: Environment } {
  if (!env) {
    throw new Error('Missing environment: pass it with -c env=<env>')
  }
  if (!(ENVIRONMENTS as readonly string[]).includes(env)) {
    throw new Error(`Invalid environment "${env}": expected one of ${ENVIRONMENTS.join(', ')}`)
  }
  const shared = readJson5(join(configDir, 'config.json5'))
  const envFile = join(configDir, `config.${env}.json5`)
  if (!existsSync(envFile)) {
    throw new Error(`Unknown environment "${env}": ${envFile} not found`)
  }
  const overrides = readJson5(envFile)
  const result = schema.safeParse(deepMerge(shared, overrides))
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `"${issue.path.join('.')}": ${issue.message}`)
    throw new Error(`Invalid config field ${issues.join('; ')} for environment "${env}"`)
  }
  return { ...result.data, env: env as Environment }
}
