# Notes: telemetry store

## Deviations from the design

### K8: `@aws-sdk/util-dynamodb` pin (task 3.7)

Design K8 and task 3.7 call for `@aws-sdk/util-dynamodb` at the pin of `@aws-sdk/client-dynamodb`
(3.1194.0). That version does not exist for `util-dynamodb`, which publishes on its own version
line. The user decided to pin the latest published version, 3.996.11, as an exact pin
(`pnpm --filter @hecaton/api add @aws-sdk/util-dynamodb@3.996.11 --save-exact`). The two packages
therefore differ in version. Revisit when `util-dynamodb` publishes a version matching the client
or when the client pin is next bumped; confirm that `marshall` and `unmarshall` still agree with
the client's `AttributeValue` type.
