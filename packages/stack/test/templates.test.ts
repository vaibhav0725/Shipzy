import * as cdk from 'aws-cdk-lib';
import { describe, expect, it } from 'vitest';
import { DashboardStack } from '../src/dashboard-stack';
import { DomainStack } from '../src/domain-stack';
import { ShipzyStack } from '../src/shipzy-stack';
import { SiteStack } from '../src/site-stack';

// The CloudFormation templates the CLI deploys, kept as files next to this test. Any change to a stack shows up in
// review as a diff of its template. Look hard at a changed logical id or a changed property that forces replacement:
// on an existing install that means CloudFormation deletes and recreates the resource (a distribution, the routing
// table, a bucket). Run `npm test -- -u` to accept an intended change.

const stacks = {
  main: (app: cdk.App) => new ShipzyStack(app, 'Deployer', { synthesizer: synthesizer() }),
  domain: (app: cdk.App) => new DomainStack(app, 'DeployerDomain', { synthesizer: synthesizer() }),
  site: (app: cdk.App) => new SiteStack(app, 'DeployerSite', { synthesizer: synthesizer() }),
  dashboard: (app: cdk.App) => new DashboardStack(app, 'DeployerDashboard', { synthesizer: synthesizer() }),
};

function synthesizer() {
  return new cdk.DefaultStackSynthesizer({ generateBootstrapVersionRule: false });
}

function synth(make: (app: cdk.App) => cdk.Stack) {
  const app = new cdk.App({ analyticsReporting: false });
  const stack = make(app);
  return app.synth().getStackByName(stack.stackName).template as { Resources: Record<string, { Type: string }> };
}

describe('CloudFormation templates', () => {
  for (const [name, make] of Object.entries(stacks)) {
    it(`${name} stack matches templates/${name}.json`, async () => {
      await expect(JSON.stringify(synth(make), null, 2) + '\n').toMatchFileSnapshot(`./templates/${name}.json`);
    });
  }

  it('a stack with another name gets its own names for what CDK would otherwise share', () => {
    const resources = (stackName: string) => {
      const app = new cdk.App({ analyticsReporting: false });
      const stack = new ShipzyStack(app, stackName, { synthesizer: synthesizer() });
      return JSON.stringify(app.synth().getStackByName(stack.stackName).template);
    };
    expect(resources('Staging')).toContain('Staging');
    expect(resources('Deployer')).not.toContain('Staging');
  });
});
