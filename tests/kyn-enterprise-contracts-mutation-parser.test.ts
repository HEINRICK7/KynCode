import { describe, expect, it } from 'vitest';
import { diffOpenApiSpecs, parseOpenApiDocument } from '../src/domain/contracts/openapi-diff.js';
import { parsePitMutationXml, parseStrykerMutationJson } from '../src/domain/gates/mutation.js';
import {
  parseNonTsImports,
  registerLanguageImportParser,
} from '../src/domain/arch-guard/multilang-parser.js';
import { detectImportCycles } from '../src/domain/arch-guard/model.js';

describe('Enterprise OpenAPI diff, domain mutation testing & multi-language parsers', () => {
  it('detects breaking and non-breaking OpenAPI 3.x changes in JSON and YAML', () => {
    const base = parseOpenApiDocument(
      JSON.stringify({
        openapi: '3.1.0',
        paths: {
          '/orders': {
            post: {
              requestBody: {
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      required: ['amount'],
                      properties: {
                        amount: { type: 'number' },
                        currency: { type: 'string', enum: ['BRL', 'USD'] },
                      },
                    },
                  },
                },
              },
              responses: {
                '201': {
                  content: {
                    'application/json': {
                      schema: {
                        type: 'object',
                        properties: { id: { type: 'string' }, total: { type: 'number' } },
                      },
                    },
                  },
                },
              },
            },
            delete: { responses: { '204': {} } },
          },
        },
      })
    );
    const current = parseOpenApiDocument(
      JSON.stringify({
        openapi: '3.1.0',
        paths: {
          '/orders': {
            post: {
              requestBody: {
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      required: ['amount', 'customerId'],
                      properties: {
                        amount: { type: 'string' },
                        currency: { type: 'string', enum: ['BRL'] },
                        customerId: { type: 'string' },
                      },
                    },
                  },
                },
              },
              responses: {
                '201': {
                  content: {
                    'application/json': {
                      schema: {
                        type: 'object',
                        properties: { id: { type: 'string' }, extra: { type: 'boolean' } },
                      },
                    },
                  },
                },
              },
            },
          },
          '/health': { get: { responses: { '200': {} } } },
        },
      })
    );
    const diff = diffOpenApiSpecs(base, current);
    expect(diff.ok).toBe(false);
    expect(diff.changes.some((c) => c.code === 'endpoint_removed')).toBe(true);
    expect(diff.changes.some((c) => c.code === 'required_request_field_added')).toBe(true);
    expect(diff.changes.some((c) => c.code === 'type_changed')).toBe(true);
    expect(diff.changes.some((c) => c.code === 'enum_narrowed')).toBe(true);
    expect(diff.changes.some((c) => c.code === 'response_field_removed')).toBe(true);
    expect(
      diff.changes.some((c) => c.code === 'endpoint_added' && c.severity === 'non_breaking')
    ).toBe(true);

    const yaml = parseOpenApiDocument(
      'openapi: 3.0.3 # version note\npaths:\n  /ping: # health\n    get:\n      responses:\n        200: {}\n'
    );
    expect(yaml.paths?.['/ping']?.get).toBeDefined();

    const bodyReqDiff = diffOpenApiSpecs(
      parseOpenApiDocument(
        JSON.stringify({ paths: { '/x': { post: { requestBody: { required: false } } } } })
      ),
      parseOpenApiDocument(
        JSON.stringify({ paths: { '/x': { post: { requestBody: { required: true } } } } })
      )
    );
    expect(bodyReqDiff.ok).toBe(false);
    expect(bodyReqDiff.changes[0].code).toBe('required_request_field_added');

    const nullableDiff = diffOpenApiSpecs(
      parseOpenApiDocument(
        JSON.stringify({
          paths: {
            '/x': {
              get: {
                responses: {
                  '200': {
                    content: {
                      'application/json': {
                        schema: {
                          type: 'object',
                          properties: { name: { type: 'string', nullable: false } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        })
      ),
      parseOpenApiDocument(
        JSON.stringify({
          paths: {
            '/x': {
              get: {
                responses: {
                  '200': {
                    content: {
                      'application/json': {
                        schema: {
                          type: 'object',
                          properties: { name: { type: 'string', nullable: true } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        })
      )
    );
    expect(nullableDiff.ok).toBe(false);
    expect(nullableDiff.changes[0].code).toBe('type_changed');
  });

  it('scores Stryker JSON and PIT XML mutation reports strictly on domainGlobs', () => {
    const stryker = JSON.stringify({
      files: {
        '/repo/src/domain/order.ts': {
          mutants: [
            { status: 'Killed' },
            { status: 'Killed' },
            { status: 'Killed' },
            { status: 'Survived' },
          ],
        },
        '/repo/src/adapters/http.ts': {
          mutants: [{ status: 'Survived' }, { status: 'Survived' }, { status: 'Survived' }],
        },
      },
    });
    const stRes = parseStrykerMutationJson(stryker, ['src/domain/**'], 75);
    expect(stRes.matchedFiles).toBe(1);
    expect(stRes.mutationScorePct).toBe(75);
    expect(stRes.passed).toBe(true);

    const pit = `<mutations>
      <mutation status="KILLED"><mutatedClass>com.acme.domain.Order</mutatedClass><sourceFile>Order.java</sourceFile></mutation>
      <mutation status="SURVIVED"><mutatedClass>com.acme.domain.Order</mutatedClass><sourceFile>Order.java</sourceFile></mutation>
      <mutation status="NO_COVERAGE"><mutatedClass>com.acme.infra.Web</mutatedClass><sourceFile>Web.java</sourceFile></mutation>
    </mutations>`;
    const pitRes = parsePitMutationXml(pit, ['com/acme/domain/**'], 50);
    expect(pitRes.matchedFiles).toBe(1);
    expect(pitRes.mutationScorePct).toBe(50);
    expect(pitRes.passed).toBe(true);
  });

  it('strips comments, handles multi-line imports, resolves cross-file cycles and supports custom plugins', () => {
    const files = new Set([
      'src/main/java/com/acme/A.java',
      'src/main/java/com/acme/B.java',
      'pkg/a/a.go',
      'pkg/b/b.go',
      'src/domain/mod.rs',
      'src/app/lib.py',
      'src/app/helper.py',
    ]);
    const javaA = `
      // import com.acme.Ignored;
      /* import com.acme.AlsoIgnored; */
      import com.acme.B;
      class A { String url = "https://example.com/*not-a-comment*/"; }
    `;
    const javaB = `import com.acme.A;\nclass B {}`;
    const impA = parseNonTsImports('src/main/java/com/acme/A.java', javaA, files);
    const impB = parseNonTsImports('src/main/java/com/acme/B.java', javaB, files);
    expect(impA).toHaveLength(1);
    expect(impA[0].resolvedFile).toBe('src/main/java/com/acme/B.java');
    expect(
      detectImportCycles([
        ...impA.map((i) => ({ from: i.fromFile, to: i.resolvedFile! })),
        ...impB.map((i) => ({ from: i.fromFile, to: i.resolvedFile! })),
      ])
    ).toHaveLength(1);

    const goA = `package a\nimport (\n  // "ignored/pkg"\n  "github.com/acme/repo/pkg/b"\n)\n`;
    const goImps = parseNonTsImports('pkg/a/a.go', goA, files);
    expect(goImps).toHaveLength(1);
    expect(goImps[0].resolvedFile).toBe('pkg/b/b.go');

    const py = `# from .ignored import x\nfrom .helper import (\n  foo,\n  bar,\n)\n`;
    const pyImps = parseNonTsImports('src/app/lib.py', py, files);
    expect(pyImps).toHaveLength(1);
    expect(pyImps[0].resolvedFile).toBe('src/app/helper.py');

    const rs = `/* outer /* nested */ still comment use std::io; */\nuse crate::{\n  domain::order,\n};\n`;
    const rsImps = parseNonTsImports('src/main.rs', rs, files);
    expect(rsImps).toHaveLength(1);
    expect(rsImps[0].resolvedFile).toBe('src/domain/mod.rs');

    registerLanguageImportParser({
      id: 'custom-test-kt',
      extensions: ['kt'],
      parse: (file) => [
        {
          fromFile: file,
          toTarget: 'custom.plugin',
          resolvedFile: null,
          isExternal: true,
          line: 1,
          language: 'Kotlin',
        },
      ],
    });
    expect(parseNonTsImports('src/Main.kt', '', files)[0].toTarget).toBe('custom.plugin');
  });
});
