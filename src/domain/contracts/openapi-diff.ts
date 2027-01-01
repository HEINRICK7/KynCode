// Pure OpenAPI 3.x semantic diff detector for breaking vs non-breaking changes (no Node imports).

export interface OpenApiChange {
  severity: 'breaking' | 'non_breaking';
  code:
    | 'endpoint_removed'
    | 'endpoint_added'
    | 'response_status_removed'
    | 'required_request_field_added'
    | 'response_field_removed'
    | 'type_changed'
    | 'enum_narrowed'
    | 'field_added';
  location: string;
  message: string;
}

export interface OpenApiDiffReport {
  schemaVersion: 1;
  ok: boolean;
  breakingCount: number;
  nonBreakingCount: number;
  changes: OpenApiChange[];
}

interface SchemaObj {
  $ref?: string;
  type?: string;
  format?: string;
  nullable?: boolean;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, SchemaObj>;
  items?: SchemaObj;
}

interface MediaObj {
  schema?: SchemaObj;
}

interface OperationObj {
  parameters?: Array<{ name?: string; in?: string; required?: boolean; schema?: SchemaObj }>;
  requestBody?: { required?: boolean; content?: Record<string, MediaObj> };
  responses?: Record<string, { content?: Record<string, MediaObj> }>;
}

export interface OpenApiDoc {
  openapi?: string;
  paths?: Record<string, Record<string, OperationObj>>;
  components?: { schemas?: Record<string, SchemaObj> };
}

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);

function isObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function parseMinimalYaml(text: string): Record<string, unknown> {
  // Supports clean indentation-based OpenAPI YAML subsets (maps and simple scalar/inline values).
  const root: Record<string, unknown> = {};
  const stack: Array<{ indent: number; obj: Record<string, unknown> }> = [
    { indent: -1, obj: root },
  ];
  const stripInlineComment = (raw: string): string => {
    let quote: string | null = null;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if ((ch === '"' || ch === "'") && raw[i - 1] !== '\\') {
        quote = quote === ch ? null : quote === null ? ch : quote;
      } else if (ch === '#' && quote === null && (i === 0 || /\s/.test(raw[i - 1]))) {
        return raw.slice(0, i).trim();
      }
    }
    return raw.trim();
  };
  const parseScalar = (raw: string): unknown => {
    const t = stripInlineComment(raw);
    if (t === 'true') return true;
    if (t === 'false') return false;
    if (t === 'null' || t === '~') return null;
    if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
    if (t.startsWith('[') && t.endsWith(']')) {
      return t
        .slice(1, -1)
        .split(',')
        .map((s) => parseScalar(s.replace(/^['"]|['"]$/g, '')))
        .filter((x) => x !== '');
    }
    return t.replace(/^['"]|['"]$/g, '');
  };

  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
    const indent = rawLine.search(/\S/);
    const line = rawLine.trim();
    if (line.startsWith('- ')) {
      const parent = stack.at(-1)?.obj;
      if (parent) {
        const list = (parent.__items as unknown[] | undefined) ?? [];
        list.push(parseScalar(line.slice(2)));
        parent.__items = list;
      }
      continue;
    }
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line
      .slice(0, colon)
      .trim()
      .replace(/^['"]|['"]$/g, '');
    const rest = stripInlineComment(line.slice(colon + 1));
    while (stack.length > 1 && stack.at(-1)!.indent >= indent) stack.pop();
    const cur = stack.at(-1)!.obj;
    if (!rest) {
      const child: Record<string, unknown> = {};
      cur[key] = child;
      stack.push({ indent, obj: child });
    } else {
      cur[key] = parseScalar(rest);
    }
  }
  const normalize = (node: unknown): unknown => {
    if (!isObj(node)) return node;
    const keys = Object.keys(node);
    if (keys.length === 1 && keys[0] === '__items' && Array.isArray(node.__items)) {
      return node.__items;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === '__items') continue;
      out[k] = normalize(v);
    }
    return out;
  };
  return normalize(root) as Record<string, unknown>;
}

export function parseOpenApiDocument(text: string): OpenApiDoc {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('OpenAPI document is empty.');
  const raw = trimmed.startsWith('{') ? JSON.parse(trimmed) : parseMinimalYaml(trimmed);
  if (!isObj(raw)) throw new Error('OpenAPI document must be an object.');
  return raw as OpenApiDoc;
}

function resolveSchema(
  schema: SchemaObj | undefined,
  doc: OpenApiDoc,
  depth = 0
): SchemaObj | undefined {
  if (!schema || depth > 8) return schema;
  if (schema.$ref && schema.$ref.startsWith('#/components/schemas/')) {
    const name = schema.$ref.slice('#/components/schemas/'.length);
    return resolveSchema(doc.components?.schemas?.[name], doc, depth + 1);
  }
  return schema;
}

function compareSchemas(
  baseRaw: SchemaObj | undefined,
  curRaw: SchemaObj | undefined,
  baseDoc: OpenApiDoc,
  curDoc: OpenApiDoc,
  location: string,
  direction: 'request' | 'response',
  changes: OpenApiChange[],
  depth = 0
) {
  if (depth > 8) return;
  const base = resolveSchema(baseRaw, baseDoc);
  const cur = resolveSchema(curRaw, curDoc);
  if (!base || !cur) return;

  if (base.type && cur.type && base.type !== cur.type) {
    changes.push({
      severity: 'breaking',
      code: 'type_changed',
      location,
      message: `Type changed from "${base.type}" to "${cur.type}".`,
    });
    return;
  }
  if (base.format && cur.format && base.format !== cur.format) {
    changes.push({
      severity: 'breaking',
      code: 'type_changed',
      location,
      message: `Format changed from "${base.format}" to "${cur.format}".`,
    });
  }
  if (direction === 'request' && base.nullable === true && cur.nullable !== true) {
    changes.push({
      severity: 'breaking',
      code: 'type_changed',
      location,
      message: `Request field/schema became non-nullable.`,
    });
  }
  if (direction === 'response' && base.nullable !== true && cur.nullable === true) {
    changes.push({
      severity: 'breaking',
      code: 'type_changed',
      location,
      message: `Response field/schema became nullable.`,
    });
  }
  if (Array.isArray(base.enum) && Array.isArray(cur.enum)) {
    const curSet = new Set(cur.enum.map((x) => JSON.stringify(x)));
    const removed = base.enum.filter((x) => !curSet.has(JSON.stringify(x)));
    if (removed.length > 0) {
      changes.push({
        severity: 'breaking',
        code: 'enum_narrowed',
        location,
        message: `Enum values removed: ${removed.map(String).join(', ')}.`,
      });
    }
  }

  const baseProps = base.properties ?? {};
  const curProps = cur.properties ?? {};
  const baseReq = new Set(base.required ?? []);
  const curReq = new Set(cur.required ?? []);

  if (direction === 'request') {
    for (const reqField of curReq) {
      if (!baseReq.has(reqField)) {
        changes.push({
          severity: 'breaking',
          code: 'required_request_field_added',
          location: `${location}.${reqField}`,
          message: `New required request field "${reqField}" added.`,
        });
      }
    }
  } else {
    for (const field of Object.keys(baseProps)) {
      if (!(field in curProps)) {
        changes.push({
          severity: 'breaking',
          code: 'response_field_removed',
          location: `${location}.${field}`,
          message: `Response field "${field}" removed.`,
        });
      }
    }
  }

  for (const field of Object.keys(curProps)) {
    if (!(field in baseProps) && !(direction === 'request' && curReq.has(field))) {
      changes.push({
        severity: 'non_breaking',
        code: 'field_added',
        location: `${location}.${field}`,
        message: `Optional/new ${direction} field "${field}" added.`,
      });
    } else if (field in baseProps) {
      compareSchemas(
        baseProps[field],
        curProps[field],
        baseDoc,
        curDoc,
        `${location}.${field}`,
        direction,
        changes,
        depth + 1
      );
    }
  }

  if (base.items && cur.items) {
    compareSchemas(
      base.items,
      cur.items,
      baseDoc,
      curDoc,
      `${location}[]`,
      direction,
      changes,
      depth + 1
    );
  }
}

export function diffOpenApiSpecs(baseDoc: OpenApiDoc, currentDoc: OpenApiDoc): OpenApiDiffReport {
  const changes: OpenApiChange[] = [];
  const basePaths = baseDoc.paths ?? {};
  const curPaths = currentDoc.paths ?? {};

  for (const [path, baseMethods] of Object.entries(basePaths)) {
    if (!isObj(baseMethods)) continue;
    const curMethods = isObj(curPaths[path]) ? curPaths[path] : {};
    for (const [method, baseOp] of Object.entries(baseMethods)) {
      if (!HTTP_METHODS.has(method.toLowerCase())) continue;
      const loc = `${method.toUpperCase()} ${path}`;
      const curOp = curMethods[method];
      if (!curOp) {
        changes.push({
          severity: 'breaking',
          code: 'endpoint_removed',
          location: loc,
          message: `Endpoint "${loc}" was removed.`,
        });
        continue;
      }

      // Request body required flag & JSON schema comparison
      if (!baseOp.requestBody?.required && curOp.requestBody?.required) {
        changes.push({
          severity: 'breaking',
          code: 'required_request_field_added',
          location: `${loc} requestBody`,
          message: `Request body became required.`,
        });
      }
      const bReqSchema = baseOp.requestBody?.content?.['application/json']?.schema;
      const cReqSchema = curOp.requestBody?.content?.['application/json']?.schema;
      compareSchemas(
        bReqSchema,
        cReqSchema,
        baseDoc,
        currentDoc,
        `${loc} request`,
        'request',
        changes
      );

      // Required query/path/header parameters added
      const baseParams = new Set(
        (baseOp.parameters ?? []).filter((p) => p.required).map((p) => `${p.in}:${p.name}`)
      );
      for (const p of curOp.parameters ?? []) {
        if (p.required && !baseParams.has(`${p.in}:${p.name}`)) {
          changes.push({
            severity: 'breaking',
            code: 'required_request_field_added',
            location: `${loc} param:${p.in}:${p.name}`,
            message: `New required ${p.in} parameter "${p.name}" added.`,
          });
        }
      }

      // 2xx responses comparison
      for (const [status, baseResp] of Object.entries(baseOp.responses ?? {})) {
        if (!/^2\d\d$/.test(status)) continue;
        const curResp = curOp.responses?.[status];
        if (!curResp) {
          changes.push({
            severity: 'breaking',
            code: 'response_status_removed',
            location: `${loc} ${status}`,
            message: `Success response status ${status} was removed.`,
          });
          continue;
        }
        compareSchemas(
          baseResp.content?.['application/json']?.schema,
          curResp.content?.['application/json']?.schema,
          baseDoc,
          currentDoc,
          `${loc} ${status}`,
          'response',
          changes
        );
      }
    }
  }

  for (const [path, curMethods] of Object.entries(curPaths)) {
    if (!isObj(curMethods)) continue;
    const baseMethods = isObj(basePaths[path]) ? basePaths[path] : {};
    for (const method of Object.keys(curMethods)) {
      if (!HTTP_METHODS.has(method.toLowerCase())) continue;
      if (!(method in baseMethods)) {
        changes.push({
          severity: 'non_breaking',
          code: 'endpoint_added',
          location: `${method.toUpperCase()} ${path}`,
          message: `New endpoint "${method.toUpperCase()} ${path}" added.`,
        });
      }
    }
  }

  const breakingCount = changes.filter((c) => c.severity === 'breaking').length;
  const nonBreakingCount = changes.length - breakingCount;
  return {
    schemaVersion: 1,
    ok: breakingCount === 0,
    breakingCount,
    nonBreakingCount,
    changes,
  };
}
