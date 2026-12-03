/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { isMap, isNode, isScalar } from 'yaml';
import { DurationSchema, isValidDuration, parseDuration } from '@kbn/workflows';
import { z } from '@kbn/zod/v4';
import {
  type StepInputSchemaResolver,
  validateStepInputRefinements,
} from './validate_step_input_refinements';
import { performComputation } from '../../../entities/workflows/store/workflow_detail/utils/computation';

const targetMessage = 'Set exactly one of agent_ids, agent_policy_ids or agent_platforms';
const packMessage = 'Set exactly one of pack or prebuilt_pack';
const waitMessage = 'wait_timeout must be above zero and at most 30m';
const commonShape = {
  agent_ids: z.array(z.string().min(1).max(512)).min(1).max(250).optional(),
  agent_policy_ids: z.array(z.string().min(1).max(64)).min(1).max(10).optional(),
  agent_platforms: z
    .array(z.enum(['linux', 'darwin', 'windows']))
    .min(1)
    .max(3)
    .optional(),
  wait_timeout: DurationSchema.refine(
    (value) =>
      isValidDuration(value) && parseDuration(value) > 0 && parseDuration(value) <= 1800000,
    waitMessage
  ).optional(),
  max_rows: z.number().int().min(1).max(10000).optional(),
};
const exactlyOneTarget = (input: {
  agent_ids?: string[];
  agent_policy_ids?: string[];
  agent_platforms?: string[];
}): boolean =>
  [input.agent_ids, input.agent_policy_ids, input.agent_platforms].filter(
    (target) => target !== undefined
  ).length === 1;
const querySchema = z
  .strictObject({
    saved_query: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[^/]+$/, 'saved_query cannot contain "/"'),
    ...commonShape,
  })
  .refine(exactlyOneTarget, { message: targetMessage });
const packSchema = z
  .strictObject({
    pack: z.string().min(1).max(256).optional(),
    prebuilt_pack: z.string().min(1).max(256).optional(),
    ...commonShape,
  })
  .refine((input) => (input.pack === undefined) !== (input.prebuilt_pack === undefined), {
    message: packMessage,
  })
  .refine(exactlyOneTarget, { message: targetMessage });
const caseSchema = z.object({
  case_id: z.string(),
  updates: z
    .object({ title: z.string().optional() })
    .refine((updates) => Object.keys(updates).length > 0, {
      message: 'updates must include at least one field',
    }),
});
const schemas: Record<string, z.ZodType> = {
  'osquery.runQuery': querySchema,
  'osquery.runPack': packSchema,
  'cases.updateCase': caseSchema,
};
const resolveInputSchema: StepInputSchemaResolver = (stepType) => schemas[stepType];
const workflow = (steps: string): string => `name: test
steps:
${steps}`;
const step = (type: string, input: string): string => `  - name: test_step
    type: ${type}
    with: ${input}`;
const validate = (yaml: string, resolver = resolveInputSchema) => {
  const { workflowLookup, yamlLineCounter, yamlDocument } = performComputation(yaml);
  if (!workflowLookup || !yamlLineCounter || !yamlDocument) {
    throw new Error('Expected computed YAML document and lookup');
  }
  return validateStepInputRefinements(workflowLookup, yamlLineCounter, resolver, yamlDocument);
};

describe('validateStepInputRefinements', () => {
  it.each([
    [
      'osquery.runQuery',
      '{ saved_query: q, agent_ids: [a1], agent_policy_ids: [p1] }',
      targetMessage,
    ],
    ['osquery.runPack', '{ pack: p, agent_ids: [a1], agent_platforms: [linux] }', targetMessage],
    [
      'osquery.runPack',
      '{ pack: p, prebuilt_pack: forensic-persistence, agent_ids: [a1] }',
      packMessage,
    ],
    ['cases.updateCase', '{ case_id: c, updates: {} }', 'updates must include at least one field'],
  ])('reports the verbatim refine for %s with %s', (type, input, message) => {
    expect(validate(workflow(step(type, input)))).toEqual([
      expect.objectContaining({
        owner: 'step-input-validation',
        ruleId: 'invalidStepInput',
        severity: 'error',
        hoverMessage: null,
        message,
      }),
    ]);
  });

  describe.each([
    ['osquery.runQuery', 'saved_query: q'],
    ['osquery.runPack', 'pack: p'],
  ])('%s wait_timeout', (type, requiredInput) => {
    it.each(['0s', '31m'])('reports %s', (timeout) => {
      expect(
        validate(
          workflow(step(type, `{ ${requiredInput}, agent_ids: [a1], wait_timeout: ${timeout} }`))
        )
      ).toEqual([expect.objectContaining({ message: waitMessage })]);
    });

    it.each(['30m', '1m30s'])('accepts %s', (timeout) => {
      expect(
        validate(
          workflow(step(type, `{ ${requiredInput}, agent_ids: [a1], wait_timeout: ${timeout} }`))
        )
      ).toEqual([]);
    });
  });

  it('finds nested steps', () => {
    expect(
      validate(
        workflow(`  - name: loop
    type: foreach
    foreach: "{{ inputs.items }}"
    steps:
      - name: nested
        type: osquery.runQuery
        with: { saved_query: q, agent_ids: [a1], wait_timeout: 31m }`)
      )
    ).toEqual([expect.objectContaining({ message: waitMessage })]);
  });

  it('anchors a field issue on its value with exact coordinates', () => {
    expect(
      validate(`name: test
enabled: true
triggers:
  - type: manual
steps:
  - name: test_step
    type: osquery.runQuery
    with:
      saved_query: q
      wait_timeout: 31m
      agent_ids: [a1]`)
    ).toEqual([
      {
        id: 'step-input-test_step-10-21-0',
        owner: 'step-input-validation',
        ruleId: 'invalidStepInput',
        severity: 'error',
        message: waitMessage,
        hoverMessage: null,
        startLineNumber: 10,
        startColumn: 21,
        endLineNumber: 10,
        endColumn: 24,
      },
    ]);
  });

  it('anchors an object issue on the with key with exact coordinates', () => {
    expect(
      validate(`name: test
enabled: true
triggers:
  - type: manual
steps:
  - name: test_step
    type: osquery.runQuery
    with: { saved_query: q, agent_ids: [a1], agent_policy_ids: [p1] }`)
    ).toEqual([
      {
        id: 'step-input-test_step-8-5-0',
        owner: 'step-input-validation',
        ruleId: 'invalidStepInput',
        severity: 'error',
        message: targetMessage,
        hoverMessage: null,
        startLineNumber: 8,
        startColumn: 5,
        endLineNumber: 8,
        endColumn: 9,
      },
    ]);
  });

  it('falls back to with when the issue path has no YAML node', () => {
    const schema = z.object({}).refine(() => false, { message: 'missing', path: ['missing'] });
    expect(validate(workflow(step('test', '{}')), () => schema)).toEqual([
      expect.objectContaining({
        message: 'missing',
        startLineNumber: 5,
        startColumn: 5,
        endColumn: 9,
      }),
    ]);
  });

  it('gives two object refines distinct ids on the same with anchor', () => {
    const results = validate(
      workflow(
        step(
          'osquery.runPack',
          '{ pack: p, prebuilt_pack: forensic-persistence, agent_ids: [a1], agent_policy_ids: [p1] }'
        )
      )
    );
    expect(results.map(({ message }) => message)).toEqual([packMessage, targetMessage]);
    expect(results.map(({ id }) => id)).toEqual([
      'step-input-test_step-5-5-0',
      'step-input-test_step-5-5-1',
    ]);
    for (const result of results) {
      expect(result).toMatchObject({
        startLineNumber: 5,
        startColumn: 5,
        endLineNumber: 5,
        endColumn: 9,
      });
    }
  });

  it.each([
    '{ saved_query: q, agent_ids: [a1], wait_timeout: "{{ inputs.timeout }}" }',
    '{ saved_query: q, agent_ids: [a1], wait_timeout: "${{ inputs.timeout }}" }',
    '{ saved_query: q, agent_ids: [a1], wait_timeout: "{% if x %}1m{% endif %}" }',
    '{ saved_query: q, agent_ids: ["{{ event.alerts[0].agent.id }}"] }',
    '{ saved_query: q, agent_ids: "{{ inputs.ids }}" }',
    '{ saved_query: q, agent_ids: "{{ inputs.ids }}", agent_policy_ids: [p1] }',
    '{ saved_query: q, agent_ids: [a1], max_rows: 0 }',
    '{ saved_query: q, agent_ids: [a1], query: x }',
    '{ saved_query: q, agent_ids: [a1], wait_timeout: abc }',
  ])('leaves templates and JSON Schema errors to existing validation: %s', (input) => {
    expect(validate(workflow(step('osquery.runQuery', input)))).toEqual([]);
  });

  it.each(['{{ inputs.value }}', '${{ inputs.value }}', '{% if x %}value{% endif %}'])(
    'filters a custom-only issue on template %s',
    (value) => {
      const schema = z.object({ value: z.string().refine(() => false, 'custom only') });
      expect(validate(workflow(step('test', `{ value: "${value}" }`)), () => schema)).toEqual([]);
    }
  );

  it('keeps an object issue when a separate field has a JSON Schema error', () => {
    expect(
      validate(
        workflow(
          step(
            'osquery.runQuery',
            '{ saved_query: q, agent_ids: [a1], agent_policy_ids: [p1], wait_timeout: abc }'
          )
        )
      )
    ).toEqual([expect.objectContaining({ message: targetMessage })]);
  });

  it.each(['console', 'elasticsearch.search'])('ignores unregistered %s', (type) => {
    expect(validate(workflow(step(type, '{ anything: invalid }')))).toEqual([]);
  });

  it.each(['', '    with:', '    with: "{{ inputs.x }}"', '    with: []'])(
    'ignores missing or non-map with: %s',
    (withLine) => {
      expect(
        validate(
          workflow(`  - name: test_step
    type: osquery.runQuery
${withLine}`)
        )
      ).toEqual([]);
    }
  );

  it('resolves an aliased target list using the document', () => {
    expect(
      validate(`name: test
consts:
  policies: &pols [p1]
steps:
  - name: test_step
    type: osquery.runQuery
    with:
      saved_query: q
      agent_ids: [a1]
      agent_policy_ids: *pols`)
    ).toEqual([expect.objectContaining({ message: targetMessage })]);
  });

  it('keeps object refines alongside an unknown-key error', () => {
    expect(
      validate(
        workflow(
          step(
            'osquery.runQuery',
            '{ saved_query: q, agent_ids: [a1], agent_policy_ids: [p1], query: x }'
          )
        )
      )
    ).toEqual([
      expect.objectContaining({ message: targetMessage, id: 'step-input-test_step-5-5-1' }),
    ]);
  });

  it.each([{ path: ['field'] }, { path: ['field', 'child'] }])(
    'suppresses custom issues under a non-custom issue at a parent or equal path: %s',
    ({ path }) => {
      const schema = z.object({ field: z.string().min(2) }).superRefine((_input, context) => {
        context.addIssue({ code: 'custom', message: 'misleading', path });
      });
      expect(validate(workflow(step('test', '{ field: x }')), () => schema)).toEqual([]);
    }
  );

  it('isolates throwing schemas and continues validating other steps', () => {
    const throwingSchema = z.object({}).transform(() => {
      throw new Error('schema failed');
    });
    const resolver: StepInputSchemaResolver = (type) =>
      type === 'throwing' ? throwingSchema : resolveInputSchema(type);
    expect(
      validate(
        workflow(`  - name: throwing_step
    type: throwing
    with: {}
${step('osquery.runQuery', '{ saved_query: q, agent_ids: [a1], wait_timeout: 31m }')}`),
        resolver
      )
    ).toEqual([expect.objectContaining({ message: waitMessage })]);
  });

  it('supports callers without the optional document', () => {
    const { workflowLookup, yamlLineCounter } = performComputation(
      workflow(step('osquery.runQuery', '{ saved_query: q, agent_ids: [a1], wait_timeout: 31m }'))
    );
    if (!workflowLookup || !yamlLineCounter) throw new Error('Expected lookup');
    expect(
      validateStepInputRefinements(workflowLookup, yamlLineCounter, resolveInputSchema)
    ).toEqual([expect.objectContaining({ message: waitMessage })]);
  });

  it('skips an issue when neither the target nor with key has a range', () => {
    const { workflowLookup, yamlLineCounter } = performComputation(
      workflow(step('osquery.runQuery', '{ saved_query: q, agent_ids: [a1], wait_timeout: 31m }'))
    );
    if (!workflowLookup || !yamlLineCounter) throw new Error('Expected lookup');
    const withPair = workflowLookup.steps.test_step.stepYamlNode.items.find(
      ({ key }) => isScalar(key) && key.value === 'with'
    );
    if (!withPair || !isScalar(withPair.key) || !isMap(withPair.value))
      throw new Error('Expected with map');
    const timeoutNode = withPair.value.get('wait_timeout', true);
    if (!isNode(timeoutNode)) throw new Error('Expected timeout node');
    withPair.key.range = undefined;
    timeoutNode.range = undefined;
    expect(
      validateStepInputRefinements(workflowLookup, yamlLineCounter, resolveInputSchema)
    ).toEqual([]);
  });
});
