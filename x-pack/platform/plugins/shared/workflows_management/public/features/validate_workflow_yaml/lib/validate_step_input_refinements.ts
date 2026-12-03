/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

/**
 * Validates refinements omitted from JSON Schema for registered extension steps.
 * `workflowLookup.steps` is keyed by step name, so duplicate names collapse to the last
 * step, as in every lookup-based validator; `duplicateStepName` flags those duplicates.
 */

import type { Document, LineCounter } from 'yaml';
import { isMap, isNode, isScalar } from 'yaml';
import { isIssueOnTemplateValue } from '@kbn/workflows-yaml';
import type { WorkflowLookup, YamlValidationResult } from '@kbn/workflows-yaml';
import type { z } from '@kbn/zod/v4';
import { stepSchemas } from '../../../../common/step_schemas';

export type StepInputSchemaResolver = (stepType: string) => z.ZodType | undefined;

export const getRegisteredStepInputSchema: StepInputSchemaResolver = (stepType) =>
  stepSchemas.getStepDefinition(stepType)?.inputSchema;

/** Returns inline custom input issues for registered steps, anchored to their YAML nodes. */
export const validateStepInputRefinements = (
  workflowLookup: WorkflowLookup,
  lineCounter: LineCounter,
  resolveInputSchema: StepInputSchemaResolver = getRegisteredStepInputSchema,
  yamlDocument?: Document
): YamlValidationResult[] => {
  const results: YamlValidationResult[] = [];
  Object.values(workflowLookup.steps).forEach((step) => {
    try {
      const schema = resolveInputSchema(step.stepType);
      if (!schema) {
        return;
      }
      const withPair = step.stepYamlNode.items.find(
        ({ key }) => isScalar(key) && key.value === 'with'
      );
      if (!withPair || !isScalar(withPair.key) || !isMap(withPair.value)) {
        return;
      }
      const withKey = withPair.key;
      const withMap = withPair.value;
      const input = yamlDocument ? withMap.toJS(yamlDocument) : withMap.toJSON();
      const result = schema.safeParse(input);
      if (result.success) {
        return;
      }
      const { issues } = result.error;
      issues.forEach((issue, issueIndex) => {
        if (
          issue.code !== 'custom' ||
          (issue.path.length > 0 && isIssueOnTemplateValue(issue, input))
        ) {
          return;
        }
        // Unknown keys do not invalidate the value at their parent path, so its refines remain useful.
        const hasSchemaIssue = issues.some(
          (other) =>
            other.code !== 'custom' &&
            other.code !== 'unrecognized_keys' &&
            other.path.length <= issue.path.length &&
            other.path.every((segment, index) => segment === issue.path[index])
        );
        if (hasSchemaIssue) {
          return;
        }
        const targetNode = issue.path.length > 0 ? withMap.getIn(issue.path, true) : undefined;
        const range = isNode(targetNode) && targetNode.range ? targetNode.range : withKey.range;
        if (!range) {
          return;
        }
        const startPos = lineCounter.linePos(range[0]);
        const endPos = lineCounter.linePos(range[1]);
        results.push({
          id: `step-input-${step.stepId}-${startPos.line}-${startPos.col}-${issueIndex}`,
          owner: 'step-input-validation',
          ruleId: 'invalidStepInput',
          severity: 'error',
          message: issue.message,
          hoverMessage: null,
          startLineNumber: startPos.line,
          startColumn: startPos.col,
          endLineNumber: endPos.line,
          endColumn: endPos.col,
        });
      });
    } catch {
      // A lazy schema, transform or async refine must not interrupt validation of other steps.
      return;
    }
  });
  return results;
};
