import { fileURLToPath } from 'node:url'
import { App } from 'aws-cdk-lib'
import { authConfigSchema } from '../src/auth/config.ts'
import { type AuthPool, authPoolName } from '../src/auth/pools.ts'
import { AuthStack } from '../src/auth/stack.ts'
import { loadConfig } from '../src/config.ts'
import { platformSynthesizer } from '../src/synthesizer.ts'

const app = new App()
const env = app.node.tryGetContext('env')
const configDir = (name: string) => fileURLToPath(new URL(`../config/${name}`, import.meta.url))

// One Cognito pool per tier, config in `config/<pool>/`.
for (const pool of ['auth', 'sandbox-auth', 'preview-auth'] satisfies AuthPool[]) {
  const config = loadConfig(env, configDir(pool), authConfigSchema)
  new AuthStack(app, authPoolName(config.env, pool), { config, pool, synthesizer: platformSynthesizer(config) })
}
