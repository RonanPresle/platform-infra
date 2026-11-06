import { fileURLToPath } from 'node:url'
import { App } from 'aws-cdk-lib'
import { loadConfig } from '../src/config.ts'
import { githubDeployRolesConfigSchema } from '../src/github-deploy-roles/config.ts'
import { GithubDeployRolesStack } from '../src/github-deploy-roles/stack.ts'
import { githubOidcProviderConfigSchema } from '../src/github-oidc-provider/config.ts'
import { GithubOidcProviderStack } from '../src/github-oidc-provider/stack.ts'
import { stackName } from '../src/naming.ts'

const app = new App()
const env = app.node.tryGetContext('env')
const configDir = (name: string) => fileURLToPath(new URL(`../config/${name}`, import.meta.url))

const oidcConfig = loadConfig(env, configDir('github-oidc-provider'), githubOidcProviderConfigSchema)
new GithubOidcProviderStack(app, stackName(oidcConfig.env, 'github-oidc-provider'), {
  config: oidcConfig,
})

const rolesConfig = loadConfig(env, configDir('github-deploy-roles'), githubDeployRolesConfigSchema)
new GithubDeployRolesStack(app, stackName(rolesConfig.env, 'github-deploy-roles'), {
  config: rolesConfig,
})
