import type { Environment } from './config.ts'

export function stackName(env: Environment, name: string): string {
  return `${env}-shared-${name}`
}
