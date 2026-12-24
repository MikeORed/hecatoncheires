import * as cdk from 'aws-cdk-lib';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import { Construct } from 'constructs';
import { NamingGenerator } from '@hecaton/core';
import { contentSecurityPolicy } from '../config/web.js';
import { apiRewriteSource, spaFallbackSource } from '../edge/edge-functions.js';

export interface HostedSiteProps {
  readonly stage: string;
  /** The Site_Build directory (`index.html` and `assets/`). */
  readonly siteAssetDir: string;
  readonly restApi: apigateway.IRestApi;
  /** Managed login domain URL. It may be a token. */
  readonly authDomainUrl: string;
}

/** The Runtime_Config object written as `config.json` (same shape as the SPA's RuntimeConfig). */
export interface RuntimeConfigValues {
  readonly stage: string;
  readonly region: string;
  readonly userPoolId: string;
  readonly clientId: string;
  readonly authDomainUrl: string;
  readonly apiBasePath: '/api';
}

export interface SiteDeploymentProps {
  readonly runtimeConfig: RuntimeConfigValues;
}

const ASSETS_CACHE_CONTROL = [
  s3deploy.CacheControl.setPublic(),
  s3deploy.CacheControl.maxAge(cdk.Duration.days(365)),
  s3deploy.CacheControl.immutable(),
];

/**
 * The hosted SPA: a private Site_Bucket behind CloudFront with origin access control, an SPA
 * fallback function on the default behavior, and `/api/*` routed to the REST API (D48, D72, D84).
 */
export class HostedSite extends Construct {
  readonly bucket: s3.Bucket;
  readonly distribution: cloudfront.Distribution;
  readonly headersPolicy: cloudfront.ResponseHeadersPolicy;
  private readonly props: HostedSiteProps;
  private siteAssets?: s3deploy.BucketDeployment;
  private siteRoot?: s3deploy.BucketDeployment;

  constructor(scope: Construct, id: string, props: HostedSiteProps) {
    super(scope, id);
    this.props = props;

    const stack = cdk.Stack.of(this);
    const naming = new NamingGenerator(props.stage);

    this.bucket = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const spaFallback = new cloudfront.Function(this, 'SpaFallbackFunction', {
      functionName: naming.spaFallbackFunctionName(),
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(spaFallbackSource()),
    });
    const apiRewrite = new cloudfront.Function(this, 'ApiRewriteFunction', {
      functionName: naming.apiRewriteFunctionName(),
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(apiRewriteSource(props.stage)),
    });

    this.headersPolicy = new cloudfront.ResponseHeadersPolicy(this, 'HeadersPolicy', {
      responseHeadersPolicyName: naming.webHeadersPolicyName(),
      securityHeadersBehavior: {
        strictTransportSecurity: {
          accessControlMaxAge: cdk.Duration.days(730),
          includeSubdomains: false,
          preload: false,
          override: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: {
          referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
          override: true,
        },
        contentSecurityPolicy: {
          contentSecurityPolicy: contentSecurityPolicy({
            region: stack.region,
            authDomainUrl: props.authDomainUrl,
          }),
          override: true,
        },
      },
    });

    const apiOrigin = new origins.HttpOrigin(
      `${props.restApi.restApiId}.execute-api.${stack.region}.${stack.urlSuffix}`,
      { protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY },
    );

    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      defaultRootObject: 'index.html',
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(this.bucket),
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        compress: true,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: this.headersPolicy,
        functionAssociations: [
          { function: spaFallback, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST },
        ],
      },
      additionalBehaviors: {
        '/api/*': {
          origin: apiOrigin,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          responseHeadersPolicy: this.headersPolicy,
          functionAssociations: [
            { function: apiRewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST },
          ],
        },
      },
    });
  }

  /** The Distribution_Url with a trailing slash. */
  get url(): string {
    return `https://${this.distribution.distributionDomainName}/`;
  }

  /**
   * Upload the site in two deployments (D87): hashed assets first, then the root files and
   * `config.json` with an invalidation. Called after the Hosted_Client exists, because
   * `config.json` holds its ID and the client holds this distribution's URL.
   */
  addSiteDeployments(deployment: SiteDeploymentProps): void {
    if (this.siteAssets !== undefined) {
      throw new Error('addSiteDeployments was already called');
    }
    const { siteAssetDir } = this.props;

    this.siteAssets = new s3deploy.BucketDeployment(this, 'SiteAssets', {
      sources: [s3deploy.Source.asset(`${siteAssetDir}/assets`)],
      destinationBucket: this.bucket,
      destinationKeyPrefix: 'assets/',
      cacheControl: ASSETS_CACHE_CONTROL,
      prune: false,
    });

    this.siteRoot = new s3deploy.BucketDeployment(this, 'SiteRoot', {
      sources: [
        s3deploy.Source.asset(siteAssetDir, { exclude: ['assets', 'assets/**'] }),
        s3deploy.Source.jsonData('config.json', deployment.runtimeConfig),
      ],
      destinationBucket: this.bucket,
      cacheControl: [s3deploy.CacheControl.noCache()],
      prune: false,
      distribution: this.distribution,
      distributionPaths: ['/*'],
    });
    this.siteRoot.node.addDependency(this.siteAssets);
  }
}
