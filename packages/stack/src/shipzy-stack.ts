import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as codebuild from 'aws-cdk-lib/aws-codebuild';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';

// Stands in for the engine code until `shipzy init` has uploaded the real zip (see EngineKey).
const ENGINE_PLACEHOLDER =
  "exports.promote = exports.webhook = async () => { throw new Error('Engine code is not installed yet. Run: shipzy init'); };";

export class ShipzyStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const bucket = new s3.Bucket(this, 'Sites', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const routes = new cloudfront.KeyValueStore(this, 'Routes', {
      comment: 'host -> deployment prefix',
    });

    const router = new cloudfront.Function(this, 'Router', {
      code: cloudfront.FunctionCode.fromFile({
        filePath: path.resolve(__dirname, '../edge/router.js'),
      }),
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      keyValueStore: routes,
    });

    // CDK derives these two physical names from the construct path, so they are identical in every stack and a
    // second stack (`--stack-name`) in the same account would collide. A stack called "Deployer" keeps its
    // original names, because changing them would replace the routing table and wipe its routes.
    const isDefaultStack = new cdk.CfnCondition(this, 'IsDefaultStackName', {
      expression: cdk.Fn.conditionEquals(cdk.Aws.STACK_NAME, 'Deployer'),
    });
    (routes.node.defaultChild as cloudfront.CfnKeyValueStore).addPropertyOverride('Name', {
      'Fn::If': [isDefaultStack.logicalId, 'DeployerRoutesDF7DC447', { 'Fn::Sub': '${AWS::StackName}-routes' }],
    });
    (router.node.defaultChild as cloudfront.CfnFunction).addPropertyOverride('Name', {
      'Fn::If': [
        isDefaultStack.logicalId,
        { 'Fn::Join': ['', [{ Ref: 'AWS::Region' }, 'DeployerRouterD968BC17']] },
        { 'Fn::Sub': '${AWS::StackName}-router' },
      ],
    });

    const distribution = new cloudfront.Distribution(this, 'Cdn', {
      comment: 'shipzy static sites',
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      // A missing file is a 403 from the private bucket. CloudFront shows /404.html from the bucket root with a real 404
      // status (`shipzy init` puts a small page there; it shows the site's own 404.html when there is one).
      errorResponses: [403, 404].map((httpStatus) => ({
        httpStatus,
        responseHttpStatus: 404,
        responsePagePath: '/404.html',
        ttl: cdk.Duration.seconds(0),
      })),
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        functionAssociations: [{ function: router, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
    });

    // The distribution's Origin Access Control is account-global by name as well (see above).
    const oac = this.node.findAll().find((c): c is cloudfront.CfnOriginAccessControl => c instanceof cloudfront.CfnOriginAccessControl);
    oac?.addPropertyOverride('OriginAccessControlConfig.Name', {
      'Fn::If': [isDefaultStack.logicalId, 'DeployerCdnOrigin1S3OriginAccessControl657ACE9E', { 'Fn::Sub': '${AWS::StackName}-oac' }],
    });

    // Custom-domain distributions (see `shipzy domain`) are separate stacks that read this bucket through the
    // same Origin Access Control. The statement the origin adds names only the main distribution, so allow
    // this account's distributions as well.
    bucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowAccountDistributionsViaOac',
        principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
        actions: ['s3:GetObject'],
        resources: [bucket.arnForObjects('*')],
        conditions: {
          StringLike: {
            'AWS:SourceArn': cdk.Stack.of(this).formatArn({
              service: 'cloudfront',
              region: '',
              resource: 'distribution',
              resourceName: '*',
            }),
          },
        },
      }),
    );

    // ---- Builds: remote builds, GitHub webhook, and the engine that promotes a finished build ----

    // The Lambda code is a zip in the Builds bucket, uploaded by `shipzy init` after the bucket
    // exists, so the stack needs no `cdk bootstrap` and no asset publishing.
    // Which shipzy version last ran `init` on this stack. Nothing uses it: the CLI reads it back to warn when it and
    // the stack are out of step (apps/cli/src/lib/version.ts).
    new cdk.CfnParameter(this, 'ShipzyVersion', {
      type: 'String',
      default: '',
      description: 'The shipzy version that last updated this stack; set by `shipzy init`',
    });
    const engineKey = new cdk.CfnParameter(this, 'EngineKey', {
      type: 'String',
      default: '',
      description: 'S3 key (in the Builds bucket) of the engine zip; set by `shipzy init`',
    });
    const hasEngine = new cdk.CfnCondition(this, 'HasEngine', {
      expression: cdk.Fn.conditionNot(cdk.Fn.conditionEquals(engineKey.valueAsString, '')),
    });

    const builds = new s3.Bucket(this, 'Builds', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      lifecycleRules: [
        // Uploaded sources are only needed while a build runs. `engine/` is deliberately not expired.
        {
          id: 'expire-sources',
          prefix: 'src/',
          expiration: cdk.Duration.days(7),
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(1),
        },
      ],
    });

    const webhookSecret = new secretsmanager.Secret(this, 'WebhookSecret', {
      description: 'Shared secret GitHub signs push webhooks with',
      generateSecretString: { passwordLength: 40, excludePunctuation: true },
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    // Created with a throwaway value; `shipzy github connect` replaces it with the user's token.
    const githubToken = new secretsmanager.Secret(this, 'GithubToken', {
      description: 'GitHub token used to clone private repositories',
      generateSecretString: { passwordLength: 16, excludePunctuation: true },
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const lambdaCode = (key: string) =>
      ({
        'Fn::If': [hasEngine.logicalId, { S3Bucket: builds.bucketName, S3Key: key }, { ZipFile: ENGINE_PLACEHOLDER }],
      }) as unknown;

    const makeFunction = (id: string, suffix: string, handler: string, memory: number, timeout: number, env: Record<string, string>) => {
      const name = cdk.Fn.sub('${AWS::StackName}-' + suffix);
      const fn = new lambda.Function(this, id, {
        functionName: name,
        runtime: lambda.Runtime.NODEJS_22_X,
        handler,
        code: lambda.Code.fromInline(ENGINE_PLACEHOLDER),
        memorySize: memory,
        timeout: cdk.Duration.seconds(timeout),
        environment: env,
        logGroup: new logs.LogGroup(this, `${id}Logs`, {
          logGroupName: cdk.Fn.sub('/aws/lambda/${AWS::StackName}-' + suffix),
          retention: logs.RetentionDays.TWO_WEEKS,
          removalPolicy: cdk.RemovalPolicy.DESTROY,
        }),
      });
      (fn.node.defaultChild as lambda.CfnFunction).addPropertyOverride('Code', lambdaCode(engineKey.valueAsString));
      return fn;
    };

    // Promotes a finished build: points the host at it, records it, prunes old deployments.
    const engine = makeFunction('Engine', 'engine', 'index.promote', 512, 300, {
      SITES_BUCKET: bucket.bucketName,
      KVS_ARN: routes.keyValueStoreArn,
      DEFAULT_HOST: distribution.distributionDomainName,
      GITHUB_TOKEN_SECRET_ARN: githubToken.secretArn,
    });
    bucket.grantReadWrite(engine);
    // Pull request previews: the engine checks the pull request is still open and comments on it.
    githubToken.grantRead(engine);
    engine.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          'cloudfront-keyvaluestore:DescribeKeyValueStore',
          'cloudfront-keyvaluestore:GetKey',
          'cloudfront-keyvaluestore:ListKeys',
          'cloudfront-keyvaluestore:PutKey',
          'cloudfront-keyvaluestore:DeleteKey',
        ],
        resources: [routes.keyValueStoreArn],
      }),
    );

    const buildSpec = codebuild.BuildSpec.fromObject({
      version: '0.2',
      env: { shell: 'bash' },
      phases: {
        install: { 'runtime-versions': { nodejs: 22 } },
        // The script lives in the Builds bucket (uploaded by `shipzy init`) so CodeBuild never echoes
        // it into build logs or failure messages.
        build: {
          commands: ['aws s3 cp "s3://$BUILDS_BUCKET/scripts/build.sh" /tmp/build.sh --only-show-errors', 'bash /tmp/build.sh'],
        },
      },
    });
    const project = new codebuild.Project(this, 'Build', {
      description: 'Builds a React project and uploads it as a new deployment',
      buildSpec,
      environment: {
        buildImage: codebuild.LinuxBuildImage.STANDARD_7_0,
        computeType: codebuild.ComputeType.SMALL,
      },
      timeout: cdk.Duration.minutes(15),
      logging: {
        cloudWatch: {
          logGroup: new logs.LogGroup(this, 'BuildLogs', {
            retention: logs.RetentionDays.TWO_WEEKS,
            removalPolicy: cdk.RemovalPolicy.DESTROY,
          }),
        },
      },
      environmentVariables: {
        SITES_BUCKET: { value: bucket.bucketName },
        BUILDS_BUCKET: { value: builds.bucketName },
        ENGINE_FUNCTION: { value: engine.functionName },
        GITHUB_TOKEN_SECRET: { value: githubToken.secretArn },
        DEFAULT_HOST: { value: distribution.distributionDomainName },
      },
    });
    bucket.grantReadWrite(project);
    builds.grantRead(project, 'src/*');
    builds.grantRead(project, 'scripts/*');
    // Project environment variables are injected by CodeBuild from SSM Parameter Store (see `shipzy env`).
    project.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['ssm:GetParameters'],
        resources: [
          cdk.Stack.of(this).formatArn({ service: 'ssm', resource: 'parameter', resourceName: 'deployer/' + cdk.Aws.STACK_NAME + '/*' }),
        ],
      }),
    );
    engine.grantInvoke(project);
    githubToken.grantRead(project);

    // Receives GitHub push events. The URL is public; the HMAC signature is the access control.
    const webhook = makeFunction('Webhook', 'webhook', 'index.webhook', 256, 30, {
      SITES_BUCKET: bucket.bucketName,
      BUILD_PROJECT: project.projectName,
      WEBHOOK_SECRET_ARN: webhookSecret.secretArn,
      STACK_NAME: cdk.Aws.STACK_NAME,
      ENGINE_FUNCTION: engine.functionName,
    });
    bucket.grantRead(webhook, '.deployer/*');
    bucket.grantRead(webhook, '.deployer-meta/*');
    // A closed pull request asks the engine (which holds the routing and storage permissions) to remove its preview.
    engine.grantInvoke(webhook);
    webhookSecret.grantRead(webhook);
    webhook.addToRolePolicy(new iam.PolicyStatement({ actions: ['codebuild:StartBuild'], resources: [project.projectArn] }));
    const webhookUrl = webhook.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE });

    // ---- Spending alert: an optional monthly budget that emails before the bill surprises anyone ----

    const budgetLimit = new cdk.CfnParameter(this, 'BudgetLimit', {
      type: 'Number',
      default: 0,
      minValue: 0,
      description: 'Monthly spending alert in USD for the whole AWS account; 0 means no alert. Set by `shipzy init --budget`',
    });
    const budgetEmail = new cdk.CfnParameter(this, 'BudgetEmail', {
      type: 'String',
      default: '',
      description: 'Where the spending alert is emailed',
    });
    const hasBudget = new cdk.CfnCondition(this, 'HasBudget', {
      expression: cdk.Fn.conditionAnd(
        cdk.Fn.conditionNot(cdk.Fn.conditionEquals(budgetLimit.valueAsString, '0')),
        cdk.Fn.conditionNot(cdk.Fn.conditionEquals(budgetEmail.valueAsString, '')),
      ),
    });
    const alert = (type: 'ACTUAL' | 'FORECASTED', threshold: number): budgets.CfnBudget.NotificationWithSubscribersProperty => ({
      notification: { notificationType: type, comparisonOperator: 'GREATER_THAN', thresholdType: 'PERCENTAGE', threshold },
      subscribers: [{ subscriptionType: 'EMAIL', address: budgetEmail.valueAsString }],
    });
    const budget = new budgets.CfnBudget(this, 'MonthlyBudget', {
      budget: {
        // The IAM policy for the CLI user allows budgets named Deployer*, which is also the default stack name.
        budgetName: cdk.Fn.sub('${AWS::StackName}-monthly'),
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: budgetLimit.valueAsNumber, unit: 'USD' },
      },
      notificationsWithSubscribers: [alert('ACTUAL', 80), alert('ACTUAL', 100), alert('FORECASTED', 100)],
    });
    budget.cfnOptions.condition = hasBudget;

    // ---- Failure alerts: optional emails when a deploy, the engine or the GitHub webhook fails ----

    const alertEmail = new cdk.CfnParameter(this, 'AlertEmail', {
      type: 'String',
      default: '',
      description:
        'Where failure alerts are emailed (failed builds, engine and webhook errors); empty means none. Set by `shipzy init --alerts`',
    });
    const hasAlerts = new cdk.CfnCondition(this, 'HasAlerts', {
      expression: cdk.Fn.conditionNot(cdk.Fn.conditionEquals(alertEmail.valueAsString, '')),
    });
    // Named after the stack, so the CLI user's IAM policy (Deployer*) covers them.
    const alertTopic = new sns.CfnTopic(this, 'AlertTopic', {
      topicName: cdk.Fn.sub('${AWS::StackName}-alerts'),
      displayName: 'shipzy alerts',
    });
    alertTopic.cfnOptions.condition = hasAlerts;
    const alertSubscription = new sns.CfnSubscription(this, 'AlertSubscription', {
      topicArn: alertTopic.ref,
      protocol: 'email',
      endpoint: alertEmail.valueAsString,
    });
    alertSubscription.cfnOptions.condition = hasAlerts;
    const alarm = (
      id: string,
      suffix: string,
      description: string,
      namespace: string,
      metricName: string,
      dimension: cloudwatch.CfnAlarm.DimensionProperty,
    ) => {
      const a = new cloudwatch.CfnAlarm(this, id, {
        alarmName: cdk.Fn.sub('${AWS::StackName}-' + suffix),
        alarmDescription: description,
        namespace,
        metricName,
        dimensions: [dimension],
        statistic: 'Sum',
        period: 300,
        evaluationPeriods: 1,
        threshold: 1,
        comparisonOperator: 'GreaterThanOrEqualToThreshold',
        treatMissingData: 'notBreaching',
        alarmActions: [alertTopic.ref],
      });
      a.cfnOptions.condition = hasAlerts;
    };
    alarm(
      'BuildFailuresAlarm',
      'build-failures',
      'A remote, GitHub or preview build failed. See: shipzy builds',
      'AWS/CodeBuild',
      'FailedBuilds',
      {
        name: 'ProjectName',
        value: project.projectName,
      },
    );
    alarm(
      'EngineErrorsAlarm',
      'engine-errors',
      'The engine (promote, previews) failed. See its log in CloudWatch.',
      'AWS/Lambda',
      'Errors',
      {
        name: 'FunctionName',
        value: engine.functionName,
      },
    );
    alarm('WebhookErrorsAlarm', 'webhook-errors', 'The GitHub webhook failed: a push may not have deployed.', 'AWS/Lambda', 'Errors', {
      name: 'FunctionName',
      value: webhook.functionName,
    });

    new cdk.CfnOutput(this, 'BucketName', { value: bucket.bucketName });
    new cdk.CfnOutput(this, 'DistributionId', { value: distribution.distributionId });
    new cdk.CfnOutput(this, 'DistributionDomain', { value: distribution.distributionDomainName });
    new cdk.CfnOutput(this, 'KeyValueStoreArn', { value: routes.keyValueStoreArn });
    // What `shipzy domain add` hands to a domain stack.
    new cdk.CfnOutput(this, 'OriginDomainName', { value: bucket.bucketRegionalDomainName });
    new cdk.CfnOutput(this, 'OacId', { value: oac!.attrId });
    new cdk.CfnOutput(this, 'RouterFunctionArn', { value: router.functionArn });
    new cdk.CfnOutput(this, 'BuildsBucketName', { value: builds.bucketName });
    new cdk.CfnOutput(this, 'BuildProjectName', { value: project.projectName });
    new cdk.CfnOutput(this, 'EngineFunctionName', { value: engine.functionName });
    new cdk.CfnOutput(this, 'WebhookUrl', { value: webhookUrl.url });
    new cdk.CfnOutput(this, 'WebhookSecretArn', { value: webhookSecret.secretArn });
    new cdk.CfnOutput(this, 'GithubTokenSecretArn', { value: githubToken.secretArn });
  }
}
