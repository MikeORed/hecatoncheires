<#
.SYNOPSIS
  Post-stack-deletion cleanup of Hecatoncheires RETAIN-policy resources.

.DESCRIPTION
  When a Hecatoncheires stack is deleted (or rolled back and deleted), a set of
  resources carry RemovalPolicy.RETAIN and survive the delete. Bedrock account-
  level invocation-logging config is account state and also survives. These
  orphans then block a fresh `cdk deploy` with "already exists" collisions.

  This script deletes those retained resources so the environment can be
  redeployed clean. It is idempotent: resources already gone are skipped, not
  treated as errors.

  Authored against commit: 2e4c7c1b5b22583e9a3dcd45709df3c5fc3f8a72 (the commit
  that adds the Invocation_Store table, API Gateway account role and AppConfig
  application steps).
  Earlier stamp: 514fc0dd79d1b6624209feaf79ee2e0e9e7c9818 plus the
  phase-3-1-closeout working tree (the same steps, before they were committed).
  Earlier stamp: f7120de8d7919ab3da8cd4c43a5fc8cd0fa4d684 plus the
  cognito-auth-migration working tree (user pool and machine client secret steps).
  Earlier stamp: 4b915781edb0b785575de39f89ec2228e2d53233
  (short: 4b91578, the docs commit that refactored the phase sequencing and the
  keystone validation strategy).

  As the retained-resource set changes over time, extend the
  $RetainedResources / cleanup steps below and bump the commit stamp.

.PARAMETER Stage
  Deployment stage (e.g. "dev"). Drives resource name derivation.

.PARAMETER Account
  Target AWS account ID. Used for the S3 overflow bucket name.

.PARAMETER Region
  Target AWS region (e.g. "us-east-1").

.PARAMETER Profile
  AWS CLI profile to use for all calls.

.PARAMETER IncludeBedrockLoggingConfig
  Also delete the account-level Bedrock invocation-logging configuration.
  Off by default because it is account-wide state, not stack-scoped.

.PARAMETER WhatIf
  Report what would be deleted without deleting anything.

.EXAMPLE
  ./scripts/cleanup-retained-resources.ps1 -Stage dev -Account <account-id> -Region us-east-1 -Profile temp-creds-1 -WhatIf

.EXAMPLE
  ./scripts/cleanup-retained-resources.ps1 -Stage dev -Account <account-id> -Region us-east-1 -Profile temp-creds-1
#>

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Stage,
  [Parameter(Mandatory = $true)][string]$Account,
  [Parameter(Mandatory = $true)][string]$Region,
  [Parameter(Mandatory = $true)][string]$Profile,
  [switch]$IncludeBedrockLoggingConfig,
  [switch]$WhatIf
)

# Intentionally NOT 'Stop'. The AWS CLI writes to stderr for expected cases
# (e.g. ResourceNotFoundException on describe-table), and with 'Stop' that
# stderr text terminates the script. Native-command exit codes are checked
# explicitly via $LASTEXITCODE instead.
$ErrorActionPreference = 'Continue'

# --- Derived resource names (mirror NamingGenerator, packages/core) ---
$prefix          = "hecaton-$Stage"
$grantLedger     = "$prefix-grant-ledger"
$agentRegistry   = "$prefix-agent-registry"
$invocationStore = "$prefix-invocation-store"
$bedrockLogGroup = "/aws/bedrock/invocations/$Stage"
$overflowBucket  = "$prefix-bedrock-logs-overflow-$Account-$Region"
$userPoolName    = "$prefix-operators"
$machineSecret   = "hecaton/$Stage/machine-client"
$appConfigApp    = "$prefix-platform"
# Stack names capitalize only the first letter of the stage (stackName: itest -> Itest).
$stackStage      = $Stage.Substring(0, 1).ToUpperInvariant() + $Stage.Substring(1)
$apiGwRolePrefix = "Hecaton-$stackStage-SharedInfra-ApiGatewayCloudWatchRole"
$sharedInfraStack = "Hecaton-$stackStage-SharedInfra"

$common = @('--profile', $Profile, '--region', $Region)

function Write-Step  ($m) { Write-Host "==> $m" -ForegroundColor Cyan }
function Write-Warn  ($m) { Write-Host "    warning: $m" -ForegroundColor Red }
function Write-Skip  ($m) { Write-Host "    skip: $m" -ForegroundColor DarkGray }
function Write-Act   ($m) { Write-Host "    delete: $m" -ForegroundColor Yellow }
function Write-Done  ($m) { Write-Host "    done: $m" -ForegroundColor Green }

# Run an aws CLI call, returning $true on success. Any error is swallowed and
# reported so a missing resource never aborts the run.
#
# stderr is redirected to stdout at the process level (not via PowerShell's
# 2>&1 merge) so that CLI diagnostics — e.g. an expected ResourceNotFoundException
# from describe-table — do not trip $ErrorActionPreference = 'Stop'.
function Invoke-Aws {
  # NOTE: the parameter is CliArgs, not Args. `$Args` is an automatic variable
  # in PowerShell and cannot be used as a bound parameter name — it silently
  # binds to zero elements, which made every call run a bare `aws` and report
  # failure. See the ACTIVE-resources-reported-missing bug.
  param([string[]]$CliArgs, [switch]$Quiet)
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $out = & aws @CliArgs 2>&1 | Out-String
    $ok = $LASTEXITCODE -eq 0
  } finally {
    $ErrorActionPreference = $prev
  }
  if (-not $ok -and -not $Quiet) { Write-Host "    aws: $($out.Trim())" -ForegroundColor DarkGray }
  return $ok
}

# Run a read-only aws CLI call with text output and return Ok plus the
# whitespace-separated values it printed. The CLI prints "None" for a null
# query result, which is dropped. A failed call returns Ok = $false and no
# items, and reports the CLI message unless -Quiet is set.
function Get-AwsList {
  param([string[]]$CliArgs, [switch]$Quiet)
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $out = & aws @CliArgs --output text 2>&1 | Out-String
    $ok = $LASTEXITCODE -eq 0
  } finally {
    $ErrorActionPreference = $prev
  }
  if (-not $ok) {
    if (-not $Quiet) { Write-Host "    aws: $($out.Trim())" -ForegroundColor DarkGray }
    return [pscustomobject]@{ Ok = $false; Items = @() }
  }
  $items = @($out -split '\s+' | Where-Object { $_ -and $_ -ne 'None' })
  return [pscustomobject]@{ Ok = $true; Items = $items }
}

Write-Host ""
Write-Host "Hecatoncheires retained-resource cleanup" -ForegroundColor White
Write-Host "  stage=$Stage account=$Account region=$Region profile=$Profile" -ForegroundColor White
if ($WhatIf) { Write-Host "  MODE: WhatIf (no deletions)" -ForegroundColor Magenta }
Write-Host ""

# --- SharedInfra stack status (read once; guards the API Gateway role and AppConfig blocks) ---
# 'absent' when CloudFormation reports that the stack does not exist (or only a
# DELETE_COMPLETE record), the stack status when it exists, and 'unknown' when
# the read fails for any other reason. The role and AppConfig blocks delete
# nothing while the status is 'unknown'. The older blocks do not read it.
Write-Step "CloudFormation stack status: $sharedInfraStack (read only)"
$stackOut = (& aws cloudformation describe-stacks --stack-name $sharedInfraStack --query 'Stacks[0].StackStatus' --output text @common 2>&1 | Out-String).Trim()
$stackOk = $LASTEXITCODE -eq 0
if ($stackOk -and $stackOut -eq 'DELETE_COMPLETE') {
  $sharedInfraStatus = 'absent'
} elseif ($stackOk -and $stackOut -and $stackOut -ne 'None' -and $stackOut -notmatch '\s') {
  $sharedInfraStatus = $stackOut
} elseif (-not $stackOk -and $stackOut -match 'Stack with id \S+ does not exist') {
  $sharedInfraStatus = 'absent'
} else {
  $sharedInfraStatus = 'unknown'
}
if ($sharedInfraStatus -eq 'absent') {
  Write-Skip "not present (stack deleted)"
} elseif ($sharedInfraStatus -eq 'unknown') {
  $stackErr = @($stackOut -split "`r?`n" | Where-Object { $_.Trim() })
  $stackErrLine = if ($stackErr.Count -gt 0) { $stackErr[0].Trim() } else { "no output, status '$stackOut'" }
  Write-Warn "cannot read the status of $sharedInfraStack ($stackErrLine). The API Gateway role and AppConfig blocks delete nothing."
} else {
  Write-Warn "$sharedInfraStack still exists ($sharedInfraStatus). This script assumes the stacks are deleted: the table, log group, bucket, user pool and secret blocks do not check the stack."
}

# --- DynamoDB tables (RemovalPolicy.RETAIN) ---
foreach ($table in @($grantLedger, $agentRegistry, $invocationStore)) {
  Write-Step "DynamoDB table: $table"
  $exists = Invoke-Aws -Quiet -CliArgs (@('dynamodb', 'describe-table', '--table-name', $table) + $common)
  if (-not $exists) { Write-Skip "not present"; continue }
  if ($WhatIf) { Write-Act "$table (WhatIf)"; continue }
  Write-Act $table
  [void](Invoke-Aws -CliArgs (@('dynamodb', 'delete-table', '--table-name', $table) + $common))
  Write-Done "delete requested (async; table enters DELETING)"
}

# --- CloudWatch log group (RemovalPolicy.RETAIN) ---
Write-Step "CloudWatch log group: $bedrockLogGroup"
$lgJson = (& aws logs describe-log-groups --log-group-name-prefix $bedrockLogGroup @common 2>&1 | Out-String)
$lgExists = ($LASTEXITCODE -eq 0) -and ($lgJson -match [regex]::Escape($bedrockLogGroup))
if (-not $lgExists) {
  Write-Skip "not present"
} elseif ($WhatIf) {
  Write-Act "$bedrockLogGroup (WhatIf)"
} else {
  Write-Act $bedrockLogGroup
  [void](Invoke-Aws -CliArgs (@('logs', 'delete-log-group', '--log-group-name', $bedrockLogGroup) + $common))
  Write-Done "deleted"
}

# --- S3 overflow bucket (named bucket; RemovalPolicy.RETAIN) ---
Write-Step "S3 bucket: $overflowBucket"
$bucketExists = Invoke-Aws -Quiet -CliArgs @('s3api', 'head-bucket', '--bucket', $overflowBucket, '--profile', $Profile, '--region', $Region)
if (-not $bucketExists) {
  Write-Skip "not present"
} elseif ($WhatIf) {
  Write-Act "$overflowBucket (empty + delete) (WhatIf)"
} else {
  Write-Act "$overflowBucket (empty first, then delete)"
  # Buckets must be empty before deletion. `s3 rm --recursive` is a no-op on an
  # empty bucket, so this is safe even for a freshly created overflow bucket.
  [void](Invoke-Aws -CliArgs @('s3', 'rm', "s3://$overflowBucket", '--recursive', '--profile', $Profile, '--region', $Region))
  [void](Invoke-Aws -CliArgs @('s3api', 'delete-bucket', '--bucket', $overflowBucket, '--profile', $Profile, '--region', $Region))
  Write-Done "deleted"
}

# --- Operator user pool (retained on dev and prod, can be left on itest) ---
Write-Step "Cognito user pool: $userPoolName"
$poolIdText = (& aws cognito-idp list-user-pools --max-results 60 --query "UserPools[?Name==``$userPoolName``].Id" --output text @common 2>&1 | Out-String).Trim()
$poolIds = @()
if ($LASTEXITCODE -eq 0 -and $poolIdText) { $poolIds = @($poolIdText -split '\s+' | Where-Object { $_ }) }
if ($poolIds.Count -eq 0) {
  Write-Skip "not present"
} else {
  foreach ($poolId in $poolIds) {
    if ($WhatIf) { Write-Act "$poolId (WhatIf)"; continue }
    Write-Act $poolId
    # Deletion protection must be off before the delete.
    [void](Invoke-Aws -CliArgs (@('cognito-idp', 'update-user-pool', '--user-pool-id', $poolId, '--deletion-protection', 'INACTIVE') + $common))
    [void](Invoke-Aws -CliArgs (@('cognito-idp', 'delete-user-pool', '--user-pool-id', $poolId) + $common))
    Write-Done "deleted"
  }
}

# --- Machine client secret (a secret in its recovery window keeps its name) ---
Write-Step "Secrets Manager secret: $machineSecret"
$secretExists = Invoke-Aws -Quiet -CliArgs (@('secretsmanager', 'describe-secret', '--secret-id', $machineSecret) + $common)
if (-not $secretExists) {
  Write-Skip "not present"
} elseif ($WhatIf) {
  Write-Act "$machineSecret (force delete) (WhatIf)"
} else {
  Write-Act "$machineSecret (force delete, no recovery window)"
  [void](Invoke-Aws -CliArgs (@('secretsmanager', 'delete-secret', '--secret-id', $machineSecret, '--force-delete-without-recovery') + $common))
  Write-Done "deleted"
}

# --- API Gateway account roles (CDK retains them, GAP-P3-27) ---
# AWS::ApiGateway::Account is one setting per account and Region. The role it
# names (the active role) may still carry another stage's API logging, so it is
# never deleted. When get-account cannot be read the active role is unknown, and
# no role is deleted. A role that the SharedInfra stack still owns (an
# AWS::IAM::Role physical ID of the stack) is never deleted either; when the
# stack status or its resource list cannot be read, no role is deleted.
Write-Step "IAM roles: $apiGwRolePrefix*"
$roleList = Get-AwsList -CliArgs (@('iam', 'list-roles', '--query', "Roles[?starts_with(RoleName, '$apiGwRolePrefix')].RoleName") + $common)
if (-not $roleList.Ok) {
  Write-Skip "cannot list IAM roles, no role is deleted"
} elseif ($roleList.Items.Count -eq 0) {
  Write-Skip "not present"
} elseif ($sharedInfraStatus -eq 'unknown') {
  foreach ($role in $roleList.Items) {
    Write-Skip "$role (status of $sharedInfraStack unknown, so the roles it owns are unknown)"
  }
} else {
  $ownedRoles = @()
  $ownedOk = $true
  if ($sharedInfraStatus -ne 'absent') {
    $owned = Get-AwsList -CliArgs (@('cloudformation', 'list-stack-resources', '--stack-name', $sharedInfraStack, '--query', "StackResourceSummaries[?ResourceType=='AWS::IAM::Role'].PhysicalResourceId") + $common)
    $ownedOk = $owned.Ok
    $ownedRoles = $owned.Items
  }
  $apiGwAccount = Get-AwsList -CliArgs (@('apigateway', 'get-account', '--query', 'cloudwatchRoleArn') + $common)
  $activeRoleArn = ''
  if ($apiGwAccount.Ok -and $apiGwAccount.Items.Count -gt 0) { $activeRoleArn = $apiGwAccount.Items[0] }
  foreach ($role in $roleList.Items) {
    if (-not $apiGwAccount.Ok) {
      Write-Skip "$role (apigateway get-account failed, so the active role is unknown)"
      continue
    }
    if ($activeRoleArn -and $activeRoleArn.EndsWith("/$role")) {
      Write-Skip "$role (the Region's active API Gateway CloudWatch role, named by apigateway get-account)"
      continue
    }
    if (-not $ownedOk) {
      Write-Skip "$role (list-stack-resources of $sharedInfraStack failed, so the roles it owns are unknown)"
      continue
    }
    if ($ownedRoles -contains $role) {
      Write-Skip "$role (owned by $sharedInfraStack, status $sharedInfraStatus)"
      continue
    }
    if ($WhatIf) { Write-Act "$role (detach managed policies, delete inline policies, delete role) (WhatIf)"; continue }
    Write-Act $role
    $managed = Get-AwsList -CliArgs (@('iam', 'list-attached-role-policies', '--role-name', $role, '--query', 'AttachedPolicies[].PolicyArn') + $common)
    foreach ($policyArn in $managed.Items) {
      [void](Invoke-Aws -CliArgs (@('iam', 'detach-role-policy', '--role-name', $role, '--policy-arn', $policyArn) + $common))
    }
    $inline = Get-AwsList -CliArgs (@('iam', 'list-role-policies', '--role-name', $role, '--query', 'PolicyNames') + $common)
    foreach ($policyName in $inline.Items) {
      [void](Invoke-Aws -CliArgs (@('iam', 'delete-role-policy', '--role-name', $role, '--policy-name', $policyName) + $common))
    }
    if (Invoke-Aws -CliArgs (@('iam', 'delete-role', '--role-name', $role) + $common)) { Write-Done "deleted" }
  }
}

# --- AppConfig application left by a failed or skipped SharedInfra delete ---
# CloudFormation removes the application on a successful stack delete, so its
# presence means the delete failed (AppConfig deletion protection) or was skipped. Environments and
# configuration profiles go first, with the deletion protection check bypassed.
# The block runs only when the SharedInfra stack is absent or DELETE_FAILED
# (Requirement 5.4); any other status, or an unknown one, deletes nothing.
Write-Step "AppConfig application: $appConfigApp"
$appConfigAllowed = ($sharedInfraStatus -eq 'absent') -or ($sharedInfraStatus -eq 'DELETE_FAILED')
$apps = $null
if ($appConfigAllowed) {
  $apps = Get-AwsList -CliArgs (@('appconfig', 'list-applications', '--query', "Items[?Name=='$appConfigApp'].Id") + $common)
}
if (-not $appConfigAllowed) {
  Write-Skip "$sharedInfraStack status is $sharedInfraStatus; the application is deleted only when the stack is deleted or DELETE_FAILED"
} elseif (-not $apps.Ok) {
  Write-Skip "cannot list AppConfig applications"
} elseif ($apps.Items.Count -eq 0) {
  Write-Skip "not present"
} else {
  foreach ($appId in $apps.Items) {
    $envs = Get-AwsList -CliArgs (@('appconfig', 'list-environments', '--application-id', $appId, '--query', 'Items[].Id') + $common)
    foreach ($envId in $envs.Items) {
      if ($WhatIf) { Write-Act "environment $envId of $appId (deletion protection bypassed) (WhatIf)"; continue }
      Write-Act "environment $envId of $appId (deletion protection bypassed)"
      [void](Invoke-Aws -CliArgs (@('appconfig', 'delete-environment', '--application-id', $appId, '--environment-id', $envId, '--deletion-protection-check', 'BYPASS') + $common))
    }
    $profiles = Get-AwsList -CliArgs (@('appconfig', 'list-configuration-profiles', '--application-id', $appId, '--query', 'Items[].Id') + $common)
    foreach ($profileId in $profiles.Items) {
      $versions = Get-AwsList -CliArgs (@('appconfig', 'list-hosted-configuration-versions', '--application-id', $appId, '--configuration-profile-id', $profileId, '--query', 'Items[].VersionNumber') + $common)
      $versionText = if ($versions.Items.Count -gt 0) { $versions.Items -join ',' } else { 'none' }
      if ($WhatIf) { Write-Act "configuration profile $profileId of $appId, hosted versions $versionText first (deletion protection bypassed) (WhatIf)"; continue }
      Write-Act "configuration profile $profileId of $appId, hosted versions $versionText first (deletion protection bypassed)"
      foreach ($version in $versions.Items) {
        [void](Invoke-Aws -CliArgs (@('appconfig', 'delete-hosted-configuration-version', '--application-id', $appId, '--configuration-profile-id', $profileId, '--version-number', $version) + $common))
      }
      [void](Invoke-Aws -CliArgs (@('appconfig', 'delete-configuration-profile', '--application-id', $appId, '--configuration-profile-id', $profileId, '--deletion-protection-check', 'BYPASS') + $common))
    }
    if ($WhatIf) { Write-Act "application $appId (WhatIf)"; continue }
    Write-Act "application $appId"
    if (Invoke-Aws -CliArgs (@('appconfig', 'delete-application', '--application-id', $appId) + $common)) { Write-Done "deleted" }
  }
}

# --- Account-level Bedrock invocation-logging config (opt-in) ---
Write-Step "Bedrock invocation-logging config (account-level state)"
if (-not $IncludeBedrockLoggingConfig) {
  Write-Skip "left in place (pass -IncludeBedrockLoggingConfig to remove)"
} elseif ($WhatIf) {
  Write-Act "delete-model-invocation-logging-configuration (WhatIf)"
} else {
  Write-Act "delete-model-invocation-logging-configuration"
  [void](Invoke-Aws -CliArgs (@('bedrock', 'delete-model-invocation-logging-configuration') + $common))
  Write-Done "cleared"
}

Write-Host ""
Write-Host "Cleanup pass complete." -ForegroundColor White
Write-Host "Note: DynamoDB deletes are async. Confirm with describe-table (expect ResourceNotFoundException) before redeploying." -ForegroundColor DarkGray
Write-Host ""
