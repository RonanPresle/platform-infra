// Admin-only CDK app (tier 0). CD never runs it: `cdk deploy --all` uses bin/platform.ts.
// Always the standard bootstrap, so it never depends on the roles it helps to create.
import { fileURLToPath } from 'node:url'
import { App, DefaultStackSynthesizer } from 'aws-cdk-lib'
import { loadConfig } from '../src/config.ts'
import { githubOidcProviderConfigSchema } from '../src/github-oidc-provider/config.ts'
import { GithubOidcProviderStack, githubOidcProviderStackId } from '../src/github-oidc-provider/stack.ts'
import { previewConfigSchema } from '../src/preview/config.ts'
import { PreviewStack, previewStackId } from '../src/preview/stack.ts'

const app = new App()
const config = loadConfig(
  app.node.tryGetContext('env'),
  fileURLToPath(new URL('../config/preview', import.meta.url)),
  previewConfigSchema,
)
new PreviewStack(app, previewStackId(config.env), { config, synthesizer: new DefaultStackSynthesizer() })

const oidcConfig = loadConfig(
  app.node.tryGetContext('env'),
  fileURLToPath(new URL('../config/github-oidc-provider', import.meta.url)),
  githubOidcProviderConfigSchema,
)
new GithubOidcProviderStack(app, githubOidcProviderStackId(oidcConfig.env), {
  config: oidcConfig,
  synthesizer: new DefaultStackSynthesizer(),
})
