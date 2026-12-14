import { fileURLToPath } from 'node:url'
import { App } from 'aws-cdk-lib'
import { authConfigSchema } from '../src/auth/config.ts'
import { AuthStack } from '../src/auth/stack.ts'
import { loadConfig } from '../src/config.ts'
import { githubDeployRolesConfigSchema } from '../src/github-deploy-roles/config.ts'
import { GithubDeployRolesStack } from '../src/github-deploy-roles/stack.ts'
import { githubOidcProviderConfigSchema } from '../src/github-oidc-provider/config.ts'
import { GithubOidcProviderStack } from '../src/github-oidc-provider/stack.ts'
import { stackName } from '../src/naming.ts'
import { parseBootstrapFlag, platformSynthesizer } from '../src/synthesizer.ts'

const app = new App()
const env = app.node.tryGetContext('env')
const bootstrap = parseBootstrapFlag(app.node.tryGetContext('bootstrap'))
const configDir = (name: string) => fileURLToPath(new URL(`../config/${name}`, import.meta.url))

const oidcConfig = loadConfig(env, configDir('github-oidc-provider'), githubOidcProviderConfigSchema)
new GithubOidcProviderStack(app, stackName(oidcConfig.env, 'github-oidc-provider'), {
  config: oidcConfig,
  synthesizer: platformSynthesizer(oidcConfig.env, bootstrap),
})

const rolesConfig = loadConfig(env, configDir('github-deploy-roles'), githubDeployRolesConfigSchema)
new GithubDeployRolesStack(app, stackName(rolesConfig.env, 'github-deploy-roles'), {
  config: rolesConfig,
  synthesizer: platformSynthesizer(rolesConfig.env, bootstrap),
})

const authConfig = loadConfig(env, configDir('auth'), authConfigSchema)
new AuthStack(app, stackName(authConfig.env, 'auth'), {
  config: authConfig,
  synthesizer: platformSynthesizer(authConfig.env, bootstrap),
})

const previewAuthConfig = loadConfig(env, configDir('preview-auth'), authConfigSchema)
new AuthStack(app, `${previewAuthConfig.env}-platform-infra-preview-auth`, {
  config: previewAuthConfig,
  naming: {
    poolName: `${previewAuthConfig.env}-platform-infra-preview-auth`,
    ssmPrefix: `/${previewAuthConfig.env}/platform-infra/preview-auth`,
  },
  synthesizer: platformSynthesizer(previewAuthConfig.env, bootstrap),
})
