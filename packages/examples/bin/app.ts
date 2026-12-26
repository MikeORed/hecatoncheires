#!/usr/bin/env node
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { App } from 'aws-cdk-lib';
import { composeStage, loadSeeds } from '@hecaton/cdk';

const here = dirname(fileURLToPath(import.meta.url));

const app = new App();
composeStage(app, {
  seeds: loadSeeds(join(here, '..', 'seeds')),
  // The Site_Build is a build artifact of @hecaton/web, read as files, not imported.
  siteBuildDir: join(here, '..', '..', 'web', 'dist', 'app'),
});
app.synth();
