import * as Joi from 'joi';

export interface ActivitySummaryContent {
  headline: string;
  highlights: string[];
  risks: string[];
}

/**
 * JSON Schema sent to the provider for strict structured output. Length limits
 * are enforced afterwards by `activitySummaryValidator`, because strict mode
 * only supports a subset of JSON Schema keywords.
 */
export const ACTIVITY_SUMMARY_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    headline: { type: 'string' },
    highlights: { type: 'array', items: { type: 'string' } },
    risks: { type: 'array', items: { type: 'string' } },
  },
  required: ['headline', 'highlights', 'risks'],
  additionalProperties: false,
};

export const ACTIVITY_SUMMARY_SCHEMA_NAME = 'workspace_activity_summary';

export const activitySummaryValidator = Joi.object<ActivitySummaryContent>({
  headline: Joi.string().trim().min(1).max(200).required(),
  highlights: Joi.array()
    .items(Joi.string().trim().min(1).max(300))
    .max(6)
    .required(),
  risks: Joi.array()
    .items(Joi.string().trim().min(1).max(300))
    .max(5)
    .required(),
}).options({ abortEarly: false, convert: false });

/** Parses and validates provider output; returns null if it is unusable. */
export function parseActivitySummary(
  text: string,
): ActivitySummaryContent | null {
  let candidate: unknown;
  try {
    candidate = JSON.parse(text);
  } catch {
    return null;
  }

  const result = activitySummaryValidator.validate(candidate);
  return result.error ? null : result.value;
}
