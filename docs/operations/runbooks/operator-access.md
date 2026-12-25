# Operator access

Last verified: Not yet run end to end.

## Purpose

Sign in to the hosted operator UI, reset the admin password, and turn on TOTP multi-factor authentication on the operator user pool.

## When to use

A first sign-in after a deploy, a lost password, or a second human operator joins.

## Prerequisites

- AWS profile: the default profile, Region `us-east-1`, with Cognito admin permissions.
- The stage's `Hecaton-{Stage}-SharedInfra` outputs `UserPoolId` and `AuthDomainUrl`.
- The distribution URL of the `Hecaton-{Stage}-Web` stack, if the stage has one. Without it, run the UI locally with `pnpm --filter @hecaton/web run config:local` and `pnpm --filter @hecaton/web run dev`.
- The Admin_User address was set at deploy time with `-c adminEmail=<admin-email>`. Cognito mailed an invitation with a temporary password to it.

## Steps

### Sign in

Open the distribution URL. The UI redirects to the Cognito hosted sign-in. Enter the address and the password. On the first sign-in Cognito asks for a new password.

### Reset the admin password

This changes AWS state. It sets a password that does not need to change.

```powershell
aws cognito-idp admin-set-user-password --user-pool-id <user-pool-id> --username <admin-email> --password <new-password> --permanent
```

Do not paste the password into a document or a ticket. To send a new invitation instead, delete the user and deploy again, or use `aws cognito-idp admin-create-user` with `--message-action RESEND`.

### Turn on TOTP MFA

MFA is off by default. The pool is created with MFA off in `operator-auth.construct.ts`, and DEF-P3-31 stays open until a second human operator exists. To turn it on by hand for the pool, with no template change:

1. Allow software tokens and make MFA optional. This changes AWS state.

   ```powershell
   aws cognito-idp set-user-pool-mfa-config --user-pool-id <user-pool-id> --software-token-mfa-configuration Enabled=true --mfa-configuration OPTIONAL
   ```

2. Each operator signs in, and registers an authenticator app from their account settings, or an admin calls `associate-software-token` and `verify-software-token` with an access token.
3. When every operator has a token, set `--mfa-configuration ON`.

A later deploy of SharedInfra can reset the pool's MFA setting back to the template's `OFF`. Check after a deploy. The template change is the open part of DEF-P3-31.

## Verify

```powershell
aws cognito-idp get-user-pool-mfa-config --user-pool-id <user-pool-id>
```

The output shows the configuration you set. A sign-in asks for the one-time code.

## Recover

- Locked out of an account with MFA on: `aws cognito-idp admin-set-user-mfa-preference --user-pool-id <user-pool-id> --username <admin-email> --software-token-mfa-settings Enabled=false`, then sign in and register again.
- The invitation email never arrived: reset the password as above.
- Sign-in fails with a redirect mismatch: the app client's callback URL is the distribution URL, and it changes when the Web stack is recreated. Deploy the Web stack again.
- The pool is gone after a teardown: see [Tear down and redeploy a stage](./teardown-and-redeploy.md).

## Related

[Deploy or update a stage](./deploy-a-stage.md), DEF-P3-31, DEF-P3-32, GAP-P3-40, D49.
