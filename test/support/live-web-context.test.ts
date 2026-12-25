import { describe, expect, it } from 'vitest';
import { contextArgs } from '../live/global-setup.js';

describe('live deploy context', () => {
  it('has no deployWeb when the web switch is off', () => {
    expect(contextArgs('itest', {})).not.toContain('deployWeb');
    expect(contextArgs('itest', { HECATON_LIVE: '1' })).not.toContain('deployWeb');
    expect(contextArgs('itest', { HECATON_LIVE_WEB: '0' })).not.toContain('deployWeb');
  });

  it('appends the Log_Tap only when a group is given', () => {
    expect(contextArgs('itest', {})).not.toContain('bedrockLogTapGroup');
    expect(contextArgs('itest', {}, '/aws/bedrock/invocations/dev')).toContain(
      '-c bedrockLogTapGroup=/aws/bedrock/invocations/dev',
    );
    expect(() => contextArgs('itest', {}, 'bad name; rm')).toThrow('not a CloudWatch Logs');
  });

  it('appends -c deployWeb=true when the web switch is on', () => {
    const args = contextArgs('itest', { HECATON_LIVE_WEB: '1' });
    expect(args).toContain('-c deployWeb=true');
    expect(args).toContain('-c stage=itest');
  });
});
