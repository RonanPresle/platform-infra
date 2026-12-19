// Admin-only CDK app (tier 0). CD never runs it: `cdk deploy --all` uses bin/platform.ts.
// Always the standard bootstrap, so it never depends on the roles it helps to create.
import { fileURLToPath } from 'node:url'
import { App } from 'aws-cdk-lib'
import { loadCdConfig } from '../src/cd/config.ts'
import { CdStack, cdStackId } from '../src/cd/stack.ts'
import { loadSandboxConfig } from '../src/sandbox/config.ts'
import { SandboxStack, sandboxStackId } from '../src/sandbox/stack.ts'
import { adminSynthesizer } from '../src/synthesizer.ts'
import { loadConfig } from '../src/config.ts'
import { githubOidcProviderConfigSchema } from '../src/github-oidc-provider/config.ts'
import { GithubOidcProviderStack, githubOidcProviderStackId } from '../src/github-oidc-provider/stack.ts'
import { loadPreviewConfig } from '../src/preview/config.ts'
import { PreviewStack, previewStackId } from '../src/preview/stack.ts'

const app = new App()
const config = loadPreviewConfig(app.node.tryGetContext('env'))
new PreviewStack(app, previewStackId(config.env), { config, synthesizer: adminSynthesizer() })

const cdConfig = loadCdConfig(app.node.tryGetContext('env'))
new CdStack(app, cdStackId(cdConfig.env), { config: cdConfig, synthesizer: adminSynthesizer() })

const sandboxConfig = loadSandboxConfig(app.node.tryGetContext('env'))
new SandboxStack(app, sandboxStackId(sandboxConfig.env), { config: sandboxConfig, synthesizer: adminSynthesizer() })

const oidcConfig = loadConfig(
  app.node.tryGetContext('env'),
  fileURLToPath(new URL('../config/github-oidc-provider', import.meta.url)),
  githubOidcProviderConfigSchema,
)
new GithubOidcProviderStack(app, githubOidcProviderStackId(oidcConfig.env), {
  config: oidcConfig,
  synthesizer: adminSynthesizer(),
})
