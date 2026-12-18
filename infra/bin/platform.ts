import { fileURLToPath } from 'node:url'
import { App } from 'aws-cdk-lib'
import { authConfigSchema } from '../src/auth/config.ts'
import { AuthStack } from '../src/auth/stack.ts'
import { loadConfig } from '../src/config.ts'
import { platformSynthesizer } from '../src/synthesizer.ts'

const app = new App()
const env = app.node.tryGetContext('env')
const configDir = (name: string) => fileURLToPath(new URL(`../config/${name}`, import.meta.url))

const previewAuthConfig = loadConfig(env, configDir('preview-auth'), authConfigSchema)
new AuthStack(app, `${previewAuthConfig.env}-platform-infra-preview-auth`, {
  config: previewAuthConfig,
  naming: {
    poolName: `${previewAuthConfig.env}-platform-infra-preview-auth`,
    ssmPrefix: `/${previewAuthConfig.env}/platform-infra/preview-auth`,
  },
  synthesizer: platformSynthesizer(previewAuthConfig),
})
