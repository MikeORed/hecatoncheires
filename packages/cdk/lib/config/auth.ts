import * as cdk from 'aws-cdk-lib';

/** Access and ID token validity of the operator user pool clients. */
export const OPERATOR_ACCESS_TOKEN_VALIDITY = cdk.Duration.minutes(60);

/** Refresh token validity of the operator user pool clients. */
export const OPERATOR_REFRESH_TOKEN_VALIDITY = cdk.Duration.hours(12);
