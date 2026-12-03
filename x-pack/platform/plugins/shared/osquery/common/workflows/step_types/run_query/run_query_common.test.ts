/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { EXACTLY_ONE_TARGET_MESSAGE } from '../../contract/schemas';
import { runQueryInputSchema } from './run_query_common';

// The workflows editor reports the `custom` issues of a step's input schema (the `.refine()` checks
// that the JSON Schema behind monaco-yaml cannot express). These tests pin the shape it relies on.
describe('runQueryInputSchema refine issues', () => {
  const base = { saved_query: 'procs', agent_ids: ['agent-1'] };

  const getIssues = (input: unknown) => {
    const result = runQueryInputSchema.safeParse(input);

    return result.success ? [] : result.error.issues;
  };

  it('reports a custom issue at the root for two targets', () => {
    expect(getIssues({ ...base, agent_policy_ids: ['policy-1'] })).toEqual([
      expect.objectContaining({
        code: 'custom',
        path: [],
        message: EXACTLY_ONE_TARGET_MESSAGE,
      }),
    ]);
  });

  it.each(['0s', '31m'])('reports a custom issue on wait_timeout for %s', (waitTimeout) => {
    expect(getIssues({ ...base, wait_timeout: waitTimeout })).toEqual([
      expect.objectContaining({
        code: 'custom',
        path: ['wait_timeout'],
        message: 'wait_timeout must be above zero and at most 30m',
      }),
    ]);
  });

  it('reports invalid_format next to the custom issue for a malformed wait_timeout', () => {
    const issues = getIssues({ ...base, wait_timeout: 'abc' });

    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'invalid_format', path: ['wait_timeout'] }),
        expect.objectContaining({ code: 'custom', path: ['wait_timeout'] }),
      ])
    );
  });

  it('reports no custom issue for a templated agent_ids next to agent_policy_ids', () => {
    const issues = getIssues({
      ...base,
      agent_ids: '{{ inputs.ids }}',
      agent_policy_ids: ['p'],
    });

    expect(issues.filter((issue) => issue.code === 'custom')).toEqual([]);
  });
});
