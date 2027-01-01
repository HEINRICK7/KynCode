// Pure Draft 2020-12 JSON Schema generator for .kyncode/config.json (no Node imports).
import {
  ALLOWED_COMMAND_PROGRAMS,
  ARCH_PRESETS,
  MEMORY_HOOK_KINDS,
  PIPELINE_STAGE_IDS,
} from './config.js';

export const CONFIG_SCHEMA_ID =
  'https://raw.githubusercontent.com/HEINRICK7/KynCode/main/schemas/kyncode.config.schema.json';

function safeCommandSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['id', 'program', 'args'],
    properties: {
      id: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,63}$' },
      program: { type: 'string', enum: [...ALLOWED_COMMAND_PROGRAMS].sort() },
      args: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 1000 } },
      timeoutMs: { type: 'integer', minimum: 100, maximum: 300000, default: 60000 },
    },
  };
}

function stageRouteSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      preferredAgent: { type: 'string', minLength: 1, maxLength: 64 },
      modelTier: { type: 'string', enum: ['reasoning', 'balanced', 'fast'] },
      rationale: { type: 'string', minLength: 1, maxLength: 300 },
    },
  };
}

export function buildUnifiedConfigJsonSchema(): Record<string, unknown> {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: CONFIG_SCHEMA_ID,
    title: 'KynCode Unified Harness Configuration',
    description:
      'Schema for .kyncode/config.json (or kyn.config.json). Enables IDE autocomplete, inline validation, tiered gates, architecture guardrails, OpenAPI contracts, and staged autonomous pipelines.',
    type: 'object',
    additionalProperties: false,
    required: ['schemaVersion'],
    properties: {
      $schema: { type: 'string', maxLength: 300 },
      schemaVersion: { const: 1 },
      execution: {
        type: 'object',
        additionalProperties: false,
        properties: {
          autonomousMode: { type: 'boolean', default: false },
          maxAutoFixRetries: { type: 'integer', minimum: 1, maximum: 10, default: 3 },
          rollbackOnFailure: { type: 'boolean', default: true },
          requireHumanMergeReview: {
            const: true,
            description: 'Security invariant: cannot be disabled.',
          },
        },
      },
      memory: {
        type: 'object',
        additionalProperties: false,
        properties: {
          dir: { type: 'string', default: '.kyncode/memory' },
          hooks: {
            type: 'array',
            items: { type: 'string', enum: [...MEMORY_HOOK_KINDS] },
            uniqueItems: true,
          },
        },
      },
      architecture: {
        type: 'object',
        additionalProperties: false,
        properties: {
          preset: { type: 'string', enum: [...ARCH_PRESETS], default: 'hexagonal' },
          sourceRoot: { type: 'string', default: 'src' },
          domainDocsPath: { type: 'string', default: 'docs/domain' },
          forbidCycles: { type: 'boolean', default: true },
          rules: {
            type: 'array',
            maxItems: 50,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['name', 'from', 'disallow'],
              properties: {
                name: { type: 'string', minLength: 1, maxLength: 100 },
                from: { type: 'string', maxLength: 240 },
                disallow: {
                  type: 'array',
                  maxItems: 40,
                  items: { type: 'string', maxLength: 240 },
                },
                allowOnly: {
                  type: 'array',
                  maxItems: 40,
                  items: { type: 'string', maxLength: 240 },
                },
              },
            },
          },
          frontendGeneratedPaths: { type: 'array', items: { type: 'string', maxLength: 240 } },
          frontendModelPaths: { type: 'array', items: { type: 'string', maxLength: 240 } },
        },
      },
      gates: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tier1: { type: 'array', maxItems: 20, items: safeCommandSchema() },
          tier2: { type: 'array', maxItems: 20, items: safeCommandSchema() },
          tier3: { type: 'array', maxItems: 20, items: safeCommandSchema() },
          domainCoverage: {
            oneOf: [
              { type: 'null' },
              {
                type: 'object',
                additionalProperties: false,
                required: ['enabled', 'format', 'reportPath', 'domainGlobs', 'minLinePct'],
                properties: {
                  enabled: { type: 'boolean' },
                  format: {
                    type: 'string',
                    enum: ['lcov', 'coverage-summary-json', 'jacoco-xml'],
                  },
                  reportPath: { type: 'string', maxLength: 240 },
                  domainGlobs: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 20,
                    items: { type: 'string', maxLength: 240 },
                  },
                  minLinePct: { type: 'number', minimum: 0, maximum: 100 },
                },
              },
            ],
          },
          mutation: {
            oneOf: [
              { type: 'null' },
              {
                type: 'object',
                additionalProperties: false,
                required: ['enabled', 'tool', 'reportPath', 'domainGlobs', 'minScorePct'],
                properties: {
                  enabled: { type: 'boolean' },
                  tool: { type: 'string', enum: ['stryker-json', 'pit-xml'] },
                  reportPath: { type: 'string', maxLength: 240 },
                  domainGlobs: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 20,
                    items: { type: 'string', maxLength: 240 },
                  },
                  minScorePct: { type: 'number', minimum: 0, maximum: 100 },
                },
              },
            ],
          },
        },
      },
      contracts: {
        oneOf: [
          { type: 'null' },
          {
            type: 'object',
            additionalProperties: false,
            required: ['triggerPaths', 'protectedPaths'],
            properties: {
              triggerPaths: {
                type: 'array',
                maxItems: 40,
                items: { type: 'string', maxLength: 240 },
              },
              protectedPaths: {
                type: 'array',
                maxItems: 40,
                items: { type: 'string', maxLength: 240 },
              },
              openApiSpecPath: {
                oneOf: [{ type: 'null' }, { type: 'string', maxLength: 240 }],
              },
              specGenerator: { oneOf: [{ type: 'null' }, safeCommandSchema()] },
              clientGenerator: { oneOf: [{ type: 'null' }, safeCommandSchema()] },
            },
          },
        ],
      },
      monorepo: {
        type: 'object',
        additionalProperties: false,
        properties: {
          workspaces: {
            type: 'array',
            maxItems: 40,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'path'],
              properties: {
                id: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,63}$' },
                path: { type: 'string', maxLength: 240 },
                dependsOn: { type: 'array', items: { type: 'string' } },
                verifyCommands: { type: 'array', maxItems: 20, items: safeCommandSchema() },
              },
            },
          },
        },
      },
      router: {
        type: 'object',
        additionalProperties: false,
        properties: Object.fromEntries(PIPELINE_STAGE_IDS.map((id) => [id, stageRouteSchema()])),
      },
    },
  };
}
