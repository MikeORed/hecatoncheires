import createWrapper from '@cloudscape-design/components/test-utils/dom';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AGENT_ID, errorBody, successBody } from '../test-support/fixtures.js';
import { fakeFetch, renderWithApp, type FakeResponse } from '../test-support/helpers.js';
import { GrantForm, TRIPPED_REASON } from './grant-form.js';

const grantOk = successBody({
  agentId: AGENT_ID,
  grantId: 'g',
  configName: 'alpha',
  shapeName: 'core-invocation',
  parameters: {},
  grantedAt: '2026-12-24T10:00:00.000Z',
  grantedBy: 'user:abc',
});

function setup(response: FakeResponse, breakerState = 'armed') {
  const f = fakeFetch(() => response);
  const onGranted = vi.fn();
  renderWithApp(
    <GrantForm
      agentId={AGENT_ID}
      configName="alpha"
      breakerState={breakerState}
      onGranted={onGranted}
    />,
    { fetch: f.impl },
  );
  return { f, onGranted };
}

function selects() {
  return createWrapper(document.body).findAllSelects();
}

function chooseShape(value: string) {
  const [shape] = selects();
  shape.openDropdown();
  shape.selectOptionByValue(value);
}

function inputs() {
  return createWrapper(document.body).findAllInputs();
}

describe('GrantForm', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows no parameter fields for core-invocation', () => {
    setup({ status: 201, body: grantOk });
    chooseShape('core-invocation');
    expect(inputs()).toHaveLength(0);
  });

  it('shows bucketArn and prefix for s3-prefix-read', async () => {
    setup({ status: 201, body: grantOk });
    chooseShape('s3-prefix-read');
    expect(await screen.findByText('bucketArn')).toBeTruthy();
    expect(screen.getByText('prefix')).toBeTruthy();
    expect(inputs()).toHaveLength(2);
  });

  it('labels each shape with its risk tier', () => {
    setup({ status: 201, body: grantOk });
    const [shape] = selects();
    shape.openDropdown();
    const labels = shape
      .findDropdown()
      .findOptions()
      .map((o) => o.getElement().textContent);
    expect(labels).toContain('core-invocation (medium risk)');
    expect(labels).toContain('s3-prefix-read (low risk)');
  });

  it('confirms, then sends one POST with no grantedBy and the expiry from the submit time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-24T10:00:00.000Z'));
    const { f, onGranted } = setup({ status: 201, body: grantOk });
    chooseShape('s3-prefix-read');
    const [bucket, prefix] = inputs();
    bucket.setInputValue('arn:aws:s3:::b');
    prefix.setInputValue('p/');
    fireEvent.click(screen.getByRole('button', { name: 'Review grant' }));
    expect(document.body.textContent).toContain('bucketArn: arn:aws:s3:::b');
    expect(document.body.textContent).toContain('Config: alpha');
    expect(document.body.textContent).toContain('Expiry: 1 hour');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm grant' }));
    await waitFor(() => expect(onGranted).toHaveBeenCalledTimes(1));
    expect(f.calls).toHaveLength(1);
    const body = JSON.parse(f.calls[0].body ?? '{}');
    expect(body).toEqual({
      agentId: AGENT_ID,
      shapeName: 's3-prefix-read',
      parameters: { bucketArn: 'arn:aws:s3:::b', prefix: 'p/' },
      expiresAt: '2026-12-24T11:00:00.000Z',
    });
    expect(body).not.toHaveProperty('grantedBy');
  });

  it('shows a 409 BREAKER_TRIPPED and keeps the input', async () => {
    const { onGranted } = setup({
      status: 409,
      body: errorBody('BREAKER_TRIPPED', 'breaker is tripped'),
    });
    chooseShape('s3-prefix-read');
    const [bucket, prefix] = inputs();
    bucket.setInputValue('arn:aws:s3:::b');
    prefix.setInputValue('p/');
    fireEvent.click(screen.getByRole('button', { name: 'Review grant' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm grant' }));
    expect(await screen.findByText('breaker is tripped')).toBeTruthy();
    expect(onGranted).not.toHaveBeenCalled();
    expect(inputs()[0].getInputValue()).toBe('arn:aws:s3:::b');
  });

  it('is disabled with the D19 reason on a tripped agent', () => {
    setup({ status: 201, body: grantOk }, 'tripped');
    expect(screen.getAllByText(TRIPPED_REASON).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Review grant' }).getAttribute('aria-disabled')).toBe(
      'true',
    );
  });
});
