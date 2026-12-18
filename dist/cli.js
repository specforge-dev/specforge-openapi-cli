// src/cli.ts
import { readFile } from "node:fs/promises";

// ../specforge-core/src/parser.ts
function isPlainObject(val) {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}
function stripYamlComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && line[i - 1] !== "\\") {
      inDouble = !inDouble;
    } else if (ch === "#" && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(line[i - 1])) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}
function splitTopLevel(input, delimiter) {
  const parts = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let braceDepth = 0;
  let bracketDepth = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && input[i - 1] !== "\\") {
      inDouble = !inDouble;
    } else if (!inSingle && !inDouble) {
      if (ch === "{") braceDepth++;
      else if (ch === "}") braceDepth--;
      else if (ch === "[") bracketDepth++;
      else if (ch === "]") bracketDepth--;
      else if (ch === delimiter && braceDepth === 0 && bracketDepth === 0) {
        parts.push(current);
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim().length > 0 || parts.length > 0) {
    parts.push(current);
  }
  return parts;
}
function findUnquotedColon(text) {
  let inSingle = false;
  let inDouble = false;
  let braceDepth = 0;
  let bracketDepth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && text[i - 1] !== "\\") {
      inDouble = !inDouble;
    } else if (!inSingle && !inDouble) {
      if (ch === "{") braceDepth++;
      else if (ch === "}") braceDepth--;
      else if (ch === "[") bracketDepth++;
      else if (ch === "]") bracketDepth--;
      else if (ch === ":" && braceDepth === 0 && bracketDepth === 0) {
        const next = text[i + 1];
        if (next === void 0 || next === " " || next === "	") {
          return i;
        }
      }
    }
  }
  return -1;
}
function unquoteKey(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') || trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}
function parseScalar(raw) {
  const s = raw.trim();
  if (s === "" || s === "null" || s === "~") return null;
  if (s === "true") return true;
  if (s === "false") return false;
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith("[") && s.endsWith("]")) {
    const inner = s.slice(1, -1).trim();
    if (inner === "") return [];
    return splitTopLevel(inner, ",").map((item) => item.trim()).filter((item) => item.length > 0).map((item) => parseScalar(item));
  }
  if (s.startsWith("{") && s.endsWith("}")) {
    const inner = s.slice(1, -1).trim();
    const obj = {};
    if (inner === "") return obj;
    for (const pair of splitTopLevel(inner, ",")) {
      const colonIdx = findUnquotedColon(pair);
      if (colonIdx === -1) {
        throw new Error(`Invalid inline YAML object entry: ${pair}`);
      }
      const k = unquoteKey(pair.slice(0, colonIdx));
      const v = pair.slice(colonIdx + 1);
      obj[k] = parseScalar(v);
    }
    return obj;
  }
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (!Number.isNaN(n)) return n;
  }
  return s;
}
function tokenizeYaml(raw) {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const tokens = [];
  for (let i = 0; i < lines.length; i++) {
    const withoutComment = stripYamlComment(lines[i]);
    const trimmedRight = withoutComment.replace(/\s+$/, "");
    const trimmed = trimmedRight.trim();
    if (trimmed === "" || trimmed === "---" || trimmed === "...") continue;
    let indent = 0;
    while (indent < trimmedRight.length && trimmedRight[indent] === " ") {
      indent++;
    }
    if (trimmedRight[indent] === "	") {
      throw new Error(`Tabs are not supported for YAML indentation (line ${i + 1})`);
    }
    tokens.push({ indent, text: trimmed, lineNo: i + 1 });
  }
  return tokens;
}
function parseYamlBlock(tokens, startIdx, minIndent) {
  if (startIdx >= tokens.length) {
    return { value: null, nextIdx: startIdx };
  }
  const first = tokens[startIdx];
  if (first.text === "-" || first.text.startsWith("- ")) {
    return parseYamlSequence(tokens, startIdx, first.indent);
  }
  if (findUnquotedColon(first.text) !== -1) {
    return parseYamlMapping(tokens, startIdx, first.indent);
  }
  return { value: parseScalar(first.text), nextIdx: startIdx + 1 };
}
function parseYamlSequence(tokens, startIdx, seqIndent) {
  const arr = [];
  let idx = startIdx;
  while (idx < tokens.length) {
    const line = tokens[idx];
    if (line.indent < seqIndent) break;
    if (line.indent > seqIndent) {
      throw new Error(`Unexpected indentation in YAML sequence at line ${line.lineNo}`);
    }
    if (!(line.text === "-" || line.text.startsWith("- "))) {
      break;
    }
    const rest = line.text.slice(1).trim();
    if (rest === "") {
      idx++;
      if (idx < tokens.length && tokens[idx].indent > seqIndent) {
        const nested = parseYamlBlock(tokens, idx, tokens[idx].indent);
        arr.push(nested.value);
        idx = nested.nextIdx;
      } else {
        arr.push(null);
      }
      continue;
    }
    const colonIdx = findUnquotedColon(rest);
    if (colonIdx !== -1) {
      const virtualIndent = seqIndent + 2;
      const syntheticFirst = { indent: virtualIndent, text: rest, lineNo: line.lineNo };
      const subTokens = [syntheticFirst];
      let j = idx + 1;
      while (j < tokens.length && tokens[j].indent > seqIndent) {
        subTokens.push(tokens[j]);
        j++;
      }
      const mapped = parseYamlMapping(subTokens, 0, virtualIndent);
      arr.push(mapped.value);
      idx = j;
      continue;
    }
    arr.push(parseScalar(rest));
    idx++;
  }
  return { value: arr, nextIdx: idx };
}
function parseYamlMapping(tokens, startIdx, mapIndent) {
  const obj = {};
  let idx = startIdx;
  while (idx < tokens.length) {
    const line = tokens[idx];
    if (line.indent < mapIndent) break;
    if (line.indent > mapIndent) {
      throw new Error(`Unexpected indentation in YAML mapping at line ${line.lineNo}`);
    }
    if (line.text === "-" || line.text.startsWith("- ")) {
      break;
    }
    const colonIdx = findUnquotedColon(line.text);
    if (colonIdx === -1) {
      throw new Error(`Expected key: value pair at YAML line ${line.lineNo}: "${line.text}"`);
    }
    const key = unquoteKey(line.text.slice(0, colonIdx));
    const rest = line.text.slice(colonIdx + 1).trim();
    if (rest === "|" || rest === ">") {
      idx++;
      const blockLines = [];
      let blockIndent = -1;
      while (idx < tokens.length && tokens[idx].indent > mapIndent) {
        if (blockIndent === -1) blockIndent = tokens[idx].indent;
        blockLines.push(tokens[idx].text);
        idx++;
      }
      obj[key] = blockLines.join(rest === "|" ? "\n" : " ");
      continue;
    }
    if (rest !== "") {
      obj[key] = parseScalar(rest);
      idx++;
      continue;
    }
    idx++;
    if (idx < tokens.length && tokens[idx].indent > mapIndent) {
      const nested = parseYamlBlock(tokens, idx, tokens[idx].indent);
      obj[key] = nested.value;
      idx = nested.nextIdx;
    } else if (idx < tokens.length && tokens[idx].indent === mapIndent && (tokens[idx].text === "-" || tokens[idx].text.startsWith("- "))) {
      const nestedSeq = parseYamlSequence(tokens, idx, mapIndent);
      obj[key] = nestedSeq.value;
      idx = nestedSeq.nextIdx;
    } else {
      obj[key] = null;
    }
  }
  return { value: obj, nextIdx: idx };
}
function parseSpec(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error("Specification input is empty");
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid JSON specification: ${msg}`);
    }
    if (!isPlainObject(parsed)) {
      throw new Error("Top-level JSON specification must be an object");
    }
    return parsed;
  }
  const tokens = tokenizeYaml(raw);
  if (tokens.length === 0) {
    throw new Error("YAML specification contains no key-value entries");
  }
  const result = parseYamlBlock(tokens, 0, tokens[0].indent);
  if (!isPlainObject(result.value)) {
    throw new Error("Top-level YAML specification must be a mapping/object");
  }
  return result.value;
}
function detectSpecKind(doc) {
  if (typeof doc.openapi === "string") return "openapi-3.x";
  if (typeof doc.swagger === "string") return "swagger-2.0";
  return "json-schema";
}
function resolveRef(doc, ref, visited = /* @__PURE__ */ new Set()) {
  if (!ref.startsWith("#/")) return void 0;
  if (visited.has(ref)) return void 0;
  const segments = ref.slice(2).split("/").map((seg) => seg.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current = doc;
  for (const segment of segments) {
    if (!isPlainObject(current)) return void 0;
    current = current[segment];
  }
  if (!isPlainObject(current)) return void 0;
  if (typeof current.$ref === "string") {
    const nextVisited = new Set(visited);
    nextVisited.add(ref);
    return resolveRef(doc, current.$ref, nextVisited);
  }
  return current;
}
function derefSchema(schema, doc, visited = /* @__PURE__ */ new Set()) {
  if (!schema || !isPlainObject(schema)) return {};
  if (typeof schema.$ref !== "string") return schema;
  if (visited.has(schema.$ref)) return schema;
  const resolved = resolveRef(doc, schema.$ref, visited);
  if (!resolved) return schema;
  const nextVisited = new Set(visited);
  nextVisited.add(schema.$ref);
  const merged = { ...resolved };
  for (const [k, v] of Object.entries(schema)) {
    if (k !== "$ref" && v !== void 0) {
      merged[k] = v;
    }
  }
  if (typeof merged.$ref === "string") {
    return derefSchema(merged, doc, nextVisited);
  }
  return merged;
}

// ../specforge-core/src/diff.ts
var HTTP_METHODS = /* @__PURE__ */ new Set(["get", "post", "put", "patch", "delete", "options", "head"]);
var SEVERITY_ORDER = {
  breaking: 0,
  warning: 1,
  "non-breaking": 2
};
function isObject(val) {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}
function normalizeSchemaType(schema) {
  if (Array.isArray(schema.type)) {
    return schema.type.map(String).sort().join("|");
  }
  if (typeof schema.type === "string") return schema.type;
  if (isObject(schema.properties)) return "object";
  if (schema.items) return "array";
  return "any";
}
function isNullable(schema) {
  if (schema.nullable === true) return true;
  if (Array.isArray(schema.type) && schema.type.includes("null")) return true;
  return false;
}
function getRequiredSet(schema) {
  if (!Array.isArray(schema.required)) return /* @__PURE__ */ new Set();
  return new Set(schema.required.map(String));
}
function getEnumList(schema) {
  if (!Array.isArray(schema.enum)) return [];
  return schema.enum.map((v) => JSON.stringify(v));
}
function resolveMaybeRef(raw, doc) {
  if (!isObject(raw)) return void 0;
  if (typeof raw.$ref === "string") {
    const resolved = resolveRef(doc, raw.$ref);
    if (resolved) return { ...resolved, ...raw, $ref: void 0 };
  }
  return raw;
}
function mergeParameters(pathParams, opParams, doc) {
  const map = /* @__PURE__ */ new Map();
  const addList = (list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const p = resolveMaybeRef(item, doc);
      if (!p || typeof p.name !== "string") continue;
      const loc = typeof p.in === "string" ? p.in : "query";
      map.set(`${loc}:${p.name}`, p);
    }
  };
  addList(pathParams);
  addList(opParams);
  return map;
}
function extractBodySchema(bodyOrOp, doc) {
  if (!bodyOrOp) return void 0;
  const resolved = resolveMaybeRef(bodyOrOp, doc);
  if (!resolved) return void 0;
  if (isObject(resolved.content)) {
    const jsonMedia = resolved.content["application/json"] ?? Object.values(resolved.content).find((m) => isObject(m) && isObject(m.schema));
    if (isObject(jsonMedia) && isObject(jsonMedia.schema)) {
      return jsonMedia.schema;
    }
  }
  if (isObject(resolved.schema)) {
    return resolved.schema;
  }
  return void 0;
}
function compareSchemas(beforeRaw, afterRaw, beforeDoc, afterDoc, mode, baseLocation, changes, visitedPairs) {
  const beforeRef = typeof beforeRaw.$ref === "string" ? beforeRaw.$ref : "";
  const afterRef = typeof afterRaw.$ref === "string" ? afterRaw.$ref : "";
  if (beforeRef || afterRef) {
    const cycleKey = `${mode}:${beforeRef}->${afterRef}:${baseLocation.split(".").slice(0, 2).join(".")}`;
    if (visitedPairs.has(cycleKey)) return;
    visitedPairs.add(cycleKey);
  }
  const before = derefSchema(beforeRaw, beforeDoc);
  const after = derefSchema(afterRaw, afterDoc);
  const bType = normalizeSchemaType(before);
  const aType = normalizeSchemaType(after);
  if (bType !== aType && bType !== "any" && aType !== "any") {
    const code = mode === "request" ? "REQUEST_TYPE_CHANGED" : mode === "response" ? "RESPONSE_TYPE_CHANGED" : "SCHEMA_TYPE_CHANGED";
    changes.push({
      severity: "breaking",
      code,
      location: baseLocation,
      message: `Type changed from "${bType}" to "${aType}"`,
      before: bType,
      after: aType
    });
    return;
  }
  if (mode !== "request" && !isNullable(before) && isNullable(after)) {
    changes.push({
      severity: "breaking",
      code: mode === "response" ? "RESPONSE_MADE_NULLABLE" : "SCHEMA_MADE_NULLABLE",
      location: baseLocation,
      message: "Field became nullable, which can break strict non-null consumers",
      before: "non-null",
      after: "nullable"
    });
  }
  const bEnums = getEnumList(before);
  const aEnums = getEnumList(after);
  if (bEnums.length > 0 && aEnums.length > 0) {
    const aSet = new Set(aEnums);
    const bSet = new Set(bEnums);
    const removed = bEnums.filter((v) => !aSet.has(v));
    const added = aEnums.filter((v) => !bSet.has(v));
    if (mode === "request") {
      if (removed.length > 0) {
        changes.push({
          severity: "breaking",
          code: "REQUEST_ENUM_NARROWED",
          location: baseLocation,
          message: `Allowed request enum values removed: ${removed.join(", ")}`,
          before: bEnums.join(", "),
          after: aEnums.join(", ")
        });
      }
      if (added.length > 0) {
        changes.push({
          severity: "non-breaking",
          code: "REQUEST_ENUM_EXPANDED",
          location: baseLocation,
          message: `Allowed request enum values added: ${added.join(", ")}`,
          before: bEnums.join(", "),
          after: aEnums.join(", ")
        });
      }
    } else {
      if (added.length > 0) {
        changes.push({
          severity: "warning",
          code: mode === "response" ? "RESPONSE_ENUM_EXPANDED" : "SCHEMA_ENUM_EXPANDED",
          location: baseLocation,
          message: `New response enum values may surprise exhaustive client switches: ${added.join(", ")}`,
          before: bEnums.join(", "),
          after: aEnums.join(", ")
        });
      }
      if (removed.length > 0 && mode === "schema") {
        changes.push({
          severity: "breaking",
          code: "SCHEMA_ENUM_NARROWED",
          location: baseLocation,
          message: `Schema enum values removed: ${removed.join(", ")}`,
          before: bEnums.join(", "),
          after: aEnums.join(", ")
        });
      }
    }
  }
  const bProps = isObject(before.properties) ? before.properties : {};
  const aProps = isObject(after.properties) ? after.properties : {};
  const bReq = getRequiredSet(before);
  const aReq = getRequiredSet(after);
  for (const propName of Object.keys(bProps)) {
    const propLoc = `${baseLocation}.${propName}`;
    if (!(propName in aProps)) {
      if (mode === "response" || mode === "schema") {
        changes.push({
          severity: "breaking",
          code: mode === "response" ? "RESPONSE_PROP_REMOVED" : "SCHEMA_PROP_REMOVED",
          location: propLoc,
          message: `Property "${propName}" was removed`,
          before: propName
        });
      }
      continue;
    }
    const wasReq = bReq.has(propName);
    const isNowReq = aReq.has(propName);
    if (mode === "request") {
      if (!wasReq && isNowReq) {
        changes.push({
          severity: "breaking",
          code: "REQUEST_REQUIRED_PROP_ADDED",
          location: propLoc,
          message: `Request property "${propName}" became required`,
          before: "optional",
          after: "required"
        });
      } else if (wasReq && !isNowReq) {
        changes.push({
          severity: "non-breaking",
          code: "REQUEST_PROP_MADE_OPTIONAL",
          location: propLoc,
          message: `Request property "${propName}" became optional`,
          before: "required",
          after: "optional"
        });
      }
    } else {
      if (wasReq && !isNowReq) {
        changes.push({
          severity: "breaking",
          code: mode === "response" ? "RESPONSE_PROP_MADE_OPTIONAL" : "SCHEMA_PROP_MADE_OPTIONAL",
          location: propLoc,
          message: `Previously required property "${propName}" became optional`,
          before: "required",
          after: "optional"
        });
      } else if (!wasReq && isNowReq && mode === "schema") {
        changes.push({
          severity: "breaking",
          code: "SCHEMA_REQUIRED_PROP_ADDED",
          location: propLoc,
          message: `Schema property "${propName}" became required`,
          before: "optional",
          after: "required"
        });
      }
    }
    compareSchemas(
      bProps[propName],
      aProps[propName],
      beforeDoc,
      afterDoc,
      mode,
      propLoc,
      changes,
      visitedPairs
    );
  }
  for (const propName of Object.keys(aProps)) {
    if (propName in bProps) continue;
    const propLoc = `${baseLocation}.${propName}`;
    const isNowReq = aReq.has(propName);
    if (mode === "request") {
      if (isNowReq) {
        changes.push({
          severity: "breaking",
          code: "REQUEST_REQUIRED_PROP_ADDED",
          location: propLoc,
          message: `New required request property "${propName}" added`,
          after: "required"
        });
      } else {
        changes.push({
          severity: "non-breaking",
          code: "REQUEST_OPTIONAL_PROP_ADDED",
          location: propLoc,
          message: `New optional request property "${propName}" added`,
          after: "optional"
        });
      }
    } else if (mode === "response") {
      changes.push({
        severity: "non-breaking",
        code: "RESPONSE_PROP_ADDED",
        location: propLoc,
        message: `New response property "${propName}" added`,
        after: propName
      });
    } else {
      changes.push({
        severity: isNowReq ? "breaking" : "non-breaking",
        code: isNowReq ? "SCHEMA_REQUIRED_PROP_ADDED" : "SCHEMA_PROP_ADDED",
        location: propLoc,
        message: isNowReq ? `New required schema property "${propName}" added` : `New optional schema property "${propName}" added`,
        after: propName
      });
    }
  }
  if (isObject(before.items) && isObject(after.items)) {
    compareSchemas(
      before.items,
      after.items,
      beforeDoc,
      afterDoc,
      mode,
      `${baseLocation}[]`,
      changes,
      visitedPairs
    );
  }
}
function diffOpenApi(before, after, changes) {
  const bPaths = isObject(before.paths) ? before.paths : {};
  const aPaths = isObject(after.paths) ? after.paths : {};
  const visitedPairs = /* @__PURE__ */ new Set();
  for (const pathKey of Object.keys(bPaths)) {
    const bPathItem = isObject(bPaths[pathKey]) ? bPaths[pathKey] : {};
    const aPathItem = isObject(aPaths[pathKey]) ? aPaths[pathKey] : void 0;
    for (const method of Object.keys(bPathItem)) {
      const lowerMethod = method.toLowerCase();
      if (!HTTP_METHODS.has(lowerMethod)) continue;
      const opLoc = `${lowerMethod.toUpperCase()} ${pathKey}`;
      const bOp = isObject(bPathItem[method]) ? bPathItem[method] : void 0;
      if (!bOp) continue;
      const aOp = aPathItem && isObject(aPathItem[method]) ? aPathItem[method] : void 0;
      if (!aOp) {
        changes.push({
          severity: "breaking",
          code: "ENDPOINT_REMOVED",
          location: opLoc,
          message: `Endpoint ${opLoc} was removed`,
          before: opLoc
        });
        continue;
      }
      if (bOp.deprecated !== true && aOp.deprecated === true) {
        changes.push({
          severity: "warning",
          code: "ENDPOINT_DEPRECATED",
          location: opLoc,
          message: `Endpoint ${opLoc} was marked deprecated`,
          before: "active",
          after: "deprecated"
        });
      }
      const bParams = mergeParameters(bPathItem.parameters, bOp.parameters, before);
      const aParams = mergeParameters(aPathItem?.parameters, aOp.parameters, after);
      for (const [key, bParam] of bParams.entries()) {
        const aParam = aParams.get(key);
        const paramLoc = `${opLoc} param(${key})`;
        if (!aParam) continue;
        if (bParam.required !== true && aParam.required === true) {
          changes.push({
            severity: "breaking",
            code: "PARAM_MADE_REQUIRED",
            location: paramLoc,
            message: `Parameter "${bParam.name}" became required`,
            before: "optional",
            after: "required"
          });
        } else if (bParam.required === true && aParam.required !== true) {
          changes.push({
            severity: "non-breaking",
            code: "PARAM_MADE_OPTIONAL",
            location: paramLoc,
            message: `Parameter "${bParam.name}" became optional`,
            before: "required",
            after: "optional"
          });
        }
        if (bParam.deprecated !== true && aParam.deprecated === true) {
          changes.push({
            severity: "warning",
            code: "PARAM_DEPRECATED",
            location: paramLoc,
            message: `Parameter "${bParam.name}" was marked deprecated`,
            before: "active",
            after: "deprecated"
          });
        }
        const bParamType = normalizeSchemaType(
          derefSchema(bParam.schema ?? { type: bParam.type }, before)
        );
        const aParamType = normalizeSchemaType(
          derefSchema(aParam.schema ?? { type: aParam.type }, after)
        );
        if (bParamType !== aParamType && bParamType !== "any" && aParamType !== "any") {
          changes.push({
            severity: "breaking",
            code: "PARAM_TYPE_CHANGED",
            location: paramLoc,
            message: `Parameter "${bParam.name}" type changed from "${bParamType}" to "${aParamType}"`,
            before: bParamType,
            after: aParamType
          });
        }
      }
      for (const [key, aParam] of aParams.entries()) {
        if (bParams.has(key)) continue;
        const paramLoc = `${opLoc} param(${key})`;
        if (aParam.required === true) {
          changes.push({
            severity: "breaking",
            code: "REQUIRED_PARAM_ADDED",
            location: paramLoc,
            message: `New required parameter "${aParam.name}" added`,
            after: "required"
          });
        } else {
          changes.push({
            severity: "non-breaking",
            code: "OPTIONAL_PARAM_ADDED",
            location: paramLoc,
            message: `New optional parameter "${aParam.name}" added`,
            after: "optional"
          });
        }
      }
      const bBody = bOp.requestBody;
      const aBody = aOp.requestBody;
      if (bBody?.required !== true && aBody?.required === true) {
        changes.push({
          severity: "breaking",
          code: "REQUEST_BODY_MADE_REQUIRED",
          location: `${opLoc} requestBody`,
          message: "Request body became required",
          before: "optional",
          after: "required"
        });
      }
      const bReqSchema = extractBodySchema(bBody, before);
      const aReqSchema = extractBodySchema(aBody, after);
      if (bReqSchema && aReqSchema) {
        compareSchemas(
          bReqSchema,
          aReqSchema,
          before,
          after,
          "request",
          `${opLoc} requestBody`,
          changes,
          visitedPairs
        );
      }
      const bResps = isObject(bOp.responses) ? bOp.responses : {};
      const aResps = isObject(aOp.responses) ? aOp.responses : {};
      for (const status of Object.keys(bResps)) {
        const respLoc = `${opLoc} response(${status})`;
        if (!(status in aResps)) {
          changes.push({
            severity: "breaking",
            code: "RESPONSE_STATUS_REMOVED",
            location: respLoc,
            message: `Response status "${status}" was removed`,
            before: status
          });
          continue;
        }
        const bRespSchema = extractBodySchema(bResps[status], before);
        const aRespSchema = extractBodySchema(aResps[status], after);
        if (bRespSchema && aRespSchema) {
          compareSchemas(
            bRespSchema,
            aRespSchema,
            before,
            after,
            "response",
            respLoc,
            changes,
            visitedPairs
          );
        }
      }
      for (const status of Object.keys(aResps)) {
        if (status in bResps) continue;
        changes.push({
          severity: "non-breaking",
          code: "RESPONSE_STATUS_ADDED",
          location: `${opLoc} response(${status})`,
          message: `New response status "${status}" added`,
          after: status
        });
      }
    }
  }
  for (const pathKey of Object.keys(aPaths)) {
    const bPathItem = isObject(bPaths[pathKey]) ? bPaths[pathKey] : void 0;
    const aPathItem = isObject(aPaths[pathKey]) ? aPaths[pathKey] : {};
    for (const method of Object.keys(aPathItem)) {
      const lowerMethod = method.toLowerCase();
      if (!HTTP_METHODS.has(lowerMethod)) continue;
      if (!bPathItem || !isObject(bPathItem[method])) {
        const opLoc = `${lowerMethod.toUpperCase()} ${pathKey}`;
        changes.push({
          severity: "non-breaking",
          code: "ENDPOINT_ADDED",
          location: opLoc,
          message: `New endpoint ${opLoc} added`,
          after: opLoc
        });
      }
    }
  }
}
function diffContracts(before, after) {
  const kind = detectSpecKind(after);
  const changes = [];
  if (isObject(before.paths) || isObject(after.paths)) {
    diffOpenApi(before, after, changes);
  } else {
    compareSchemas(
      before,
      after,
      before,
      after,
      "schema",
      "root",
      changes,
      /* @__PURE__ */ new Set()
    );
  }
  changes.sort((a, b) => {
    const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sevDiff !== 0) return sevDiff;
    const locDiff = a.location.localeCompare(b.location);
    if (locDiff !== 0) return locDiff;
    return a.code.localeCompare(b.code);
  });
  const breaking = changes.filter((c) => c.severity === "breaking").length;
  const warning = changes.filter((c) => c.severity === "warning").length;
  const nonBreaking = changes.filter((c) => c.severity === "non-breaking").length;
  return {
    kind,
    summary: {
      breaking,
      warning,
      nonBreaking,
      total: changes.length,
      hasBreakingChanges: breaking > 0
    },
    changes
  };
}

// ../specforge-core/src/mock.ts
function isObject2(val) {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}
function mockStringByFormat(format) {
  switch (format) {
    case "email":
      return "developer@specforge.dev";
    case "uuid":
      return "550e8400-e29b-41d4-a716-446655440000";
    case "date-time":
      return "2026-12-13T12:00:00Z";
    case "date":
      return "2026-12-13";
    case "uri":
    case "url":
      return "https://specforge.dev/resource";
    case "ipv4":
      return "192.0.2.1";
    default:
      return "string";
  }
}
function mergeAllOf(schemas, doc) {
  const merged = { type: "object", properties: {}, required: [] };
  const mergedProps = {};
  for (const part of schemas) {
    const resolved = derefSchema(part, doc);
    if (isObject2(resolved.properties)) {
      for (const [k, v] of Object.entries(resolved.properties)) {
        mergedProps[k] = v;
      }
    }
    if (resolved.type && !merged.type) {
      merged.type = resolved.type;
    }
  }
  merged.properties = mergedProps;
  return merged;
}
function buildMock(rawSchema, doc, depth, maxDepth) {
  if (!rawSchema || !isObject2(rawSchema)) return null;
  if (depth > maxDepth) return null;
  if (rawSchema.example !== void 0) return rawSchema.example;
  if (Array.isArray(rawSchema.examples) && rawSchema.examples.length > 0) {
    return rawSchema.examples[0];
  }
  if (rawSchema.const !== void 0) return rawSchema.const;
  if (rawSchema.default !== void 0) return rawSchema.default;
  if (Array.isArray(rawSchema.enum) && rawSchema.enum.length > 0) {
    return rawSchema.enum[0];
  }
  const schema = derefSchema(rawSchema, doc);
  if (schema !== rawSchema) {
    if (schema.example !== void 0) return schema.example;
    if (schema.default !== void 0) return schema.default;
    if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  }
  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
    const merged = mergeAllOf(schema.allOf, doc);
    return buildMock(merged, doc, depth + 1, maxDepth);
  }
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    return buildMock(schema.oneOf[0], doc, depth + 1, maxDepth);
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    return buildMock(schema.anyOf[0], doc, depth + 1, maxDepth);
  }
  let primaryType;
  if (Array.isArray(schema.type)) {
    primaryType = schema.type.map(String).find((t) => t !== "null") ?? String(schema.type[0]);
  } else if (typeof schema.type === "string") {
    primaryType = schema.type;
  } else if (isObject2(schema.properties)) {
    primaryType = "object";
  } else if (isObject2(schema.items)) {
    primaryType = "array";
  }
  switch (primaryType) {
    case "object": {
      const result = {};
      if (isObject2(schema.properties)) {
        for (const [key, propSchema] of Object.entries(schema.properties)) {
          result[key] = buildMock(propSchema, doc, depth + 1, maxDepth);
        }
      }
      return result;
    }
    case "array": {
      const minItems = typeof schema.minItems === "number" && schema.minItems > 0 ? schema.minItems : 1;
      const itemSchema = isObject2(schema.items) ? schema.items : { type: "string" };
      const items = [];
      for (let i = 0; i < Math.min(minItems, 3); i++) {
        items.push(buildMock(itemSchema, doc, depth + 1, maxDepth));
      }
      return items;
    }
    case "integer": {
      if (typeof schema.minimum === "number") return Math.ceil(schema.minimum);
      return 1;
    }
    case "number": {
      if (typeof schema.minimum === "number") return schema.minimum;
      return 1.5;
    }
    case "boolean":
      return true;
    case "null":
      return null;
    case "string":
    default:
      return mockStringByFormat(typeof schema.format === "string" ? schema.format : void 0);
  }
}
function generateMockFromSchema(schema, doc = {}, options = {}) {
  const maxDepth = options.maxDepth ?? 5;
  return buildMock(schema, doc, 0, maxDepth);
}
function generateEndpointMock(doc, path, method, statusCode) {
  const paths = isObject2(doc.paths) ? doc.paths : void 0;
  if (!paths || !isObject2(paths[path])) {
    throw new Error(`Path "${path}" not found in OpenAPI document`);
  }
  const lowerMethod = method.toLowerCase();
  const op = paths[path][lowerMethod];
  if (!isObject2(op)) {
    throw new Error(`Method "${method.toUpperCase()}" not found for path "${path}"`);
  }
  const responses = op.responses;
  if (!isObject2(responses) || Object.keys(responses).length === 0) {
    throw new Error(`No responses defined for ${method.toUpperCase()} ${path}`);
  }
  const keys = Object.keys(responses);
  const chosenStatus = (statusCode && statusCode in responses ? statusCode : void 0) ?? ("200" in responses ? "200" : void 0) ?? ("201" in responses ? "201" : void 0) ?? keys.find((k) => k.startsWith("2")) ?? keys[0];
  let resp = responses[chosenStatus];
  if (resp && typeof resp.$ref === "string") {
    resp = resolveRef(doc, resp.$ref) ?? resp;
  }
  let contentType = "application/json";
  let schema;
  let directExample;
  if (resp && isObject2(resp.content)) {
    const media = resp.content["application/json"] ?? Object.values(resp.content)[0];
    if (!resp.content["application/json"]) {
      contentType = Object.keys(resp.content)[0] ?? "application/json";
    }
    if (isObject2(media)) {
      if (media.example !== void 0) directExample = media.example;
      if (isObject2(media.schema)) schema = media.schema;
    }
  } else if (resp && isObject2(resp.schema)) {
    schema = resp.schema;
  }
  const body = directExample !== void 0 ? directExample : schema ? generateMockFromSchema(schema, doc) : null;
  return {
    path,
    method: lowerMethod.toUpperCase(),
    status: chosenStatus,
    contentType,
    body
  };
}

// ../specforge-core/src/reporter.ts
function formatDiffMarkdown(report, title = "SpecForge Contract Diff Report") {
  const lines = [
    `## ${title}`,
    "",
    `- **Spec Type:** \`${report.kind}\``,
    `- **Breaking Changes:** ${report.summary.breaking}`,
    `- **Warnings:** ${report.summary.warning}`,
    `- **Non-Breaking Changes:** ${report.summary.nonBreaking}`,
    `- **Status:** ${report.summary.hasBreakingChanges ? "FAIL (Breaking Changes Detected)" : "PASS (No Breaking Changes)"}`,
    ""
  ];
  if (report.changes.length === 0) {
    lines.push("No contract differences detected.");
    return lines.join("\n");
  }
  lines.push("| Severity | Code | Location | Details |");
  lines.push("| :--- | :--- | :--- | :--- |");
  for (const ch of report.changes) {
    const safeMsg = ch.message.replace(/\|/g, "\\|");
    const safeLoc = ch.location.replace(/\|/g, "\\|");
    lines.push(`| **${ch.severity}** | \`${ch.code}\` | \`${safeLoc}\` | ${safeMsg} |`);
  }
  return lines.join("\n");
}
function formatDiffJson(report) {
  return JSON.stringify(report, null, 2);
}

// src/cli.ts
var HTTP_METHODS2 = /* @__PURE__ */ new Set(["get", "post", "put", "patch", "delete", "options", "head"]);
var HELP_TEXT = `specforge-cli v0.1.0 \u2014 Zero-dependency OpenAPI & JSON-Schema contract tool
https://specforge.dev

Usage:
  specforge diff <before> <after> [--format text|md|json] [--fail-on-breaking]
  specforge mock <spec> [--path /endpoint] [--method GET] [--status 200]
  specforge validate <spec>
  specforge --help | --version

Exit codes:
  0  Success (no blocking errors)
  1  Invalid arguments, parse failure, or broken $ref
  2  Breaking changes detected (when --fail-on-breaking is set)
`;
function getFlagValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return void 0;
  return args[idx + 1];
}
function collectLocalRefs(value, refs) {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectLocalRefs(item, refs);
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    if (k === "$ref" && typeof v === "string" && v.startsWith("#/")) {
      refs.add(v);
    } else {
      collectLocalRefs(v, refs);
    }
  }
}
function listOperations(doc) {
  const ops = [];
  if (!doc.paths || typeof doc.paths !== "object" || Array.isArray(doc.paths)) return ops;
  for (const [p, item] of Object.entries(doc.paths)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    for (const m of Object.keys(item)) {
      if (HTTP_METHODS2.has(m.toLowerCase())) {
        ops.push({ path: p, method: m.toUpperCase() });
      }
    }
  }
  return ops;
}
async function runCli(argv) {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    return { exitCode: 0, stdout: HELP_TEXT, stderr: "" };
  }
  if (argv.includes("--version") || argv.includes("-v")) {
    return { exitCode: 0, stdout: "0.1.0\n", stderr: "" };
  }
  const command = argv[0];
  const rest = argv.slice(1);
  try {
    if (command === "diff") {
      const positional = rest.filter((a, i) => {
        if (a.startsWith("--")) return false;
        const prev = rest[i - 1];
        if (prev === "--format") return false;
        return true;
      });
      if (positional.length < 2) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: "Usage: specforge diff <before> <after> [--format text|md|json] [--fail-on-breaking]\n"
        };
      }
      const [beforePath, afterPath] = positional;
      const format = (getFlagValue(rest, "--format") ?? "text").toLowerCase();
      const failOnBreaking = rest.includes("--fail-on-breaking");
      const [beforeRaw, afterRaw] = await Promise.all([
        readFile(beforePath, "utf8"),
        readFile(afterPath, "utf8")
      ]);
      const report = diffContracts(parseSpec(beforeRaw), parseSpec(afterRaw));
      let stdout;
      if (format === "json") {
        stdout = formatDiffJson(report) + "\n";
      } else if (format === "md" || format === "markdown") {
        stdout = formatDiffMarkdown(report) + "\n";
      } else {
        const lines = [
          `SpecForge Diff (${report.kind})`,
          `Breaking: ${report.summary.breaking} | Warnings: ${report.summary.warning} | Non-Breaking: ${report.summary.nonBreaking}`
        ];
        for (const ch of report.changes) {
          lines.push(`[${ch.severity.toUpperCase()}] ${ch.code} @ ${ch.location} \u2014 ${ch.message}`);
        }
        stdout = lines.join("\n") + "\n";
      }
      const exitCode = failOnBreaking && report.summary.hasBreakingChanges ? 2 : 0;
      return { exitCode, stdout, stderr: "" };
    }
    if (command === "mock") {
      const specPath = rest.find((a, i) => {
        if (a.startsWith("--")) return false;
        const prev = rest[i - 1];
        return prev !== "--path" && prev !== "--method" && prev !== "--status";
      });
      if (!specPath) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: "Usage: specforge mock <spec> [--path /endpoint] [--method GET] [--status 200]\n"
        };
      }
      const doc = parseSpec(await readFile(specPath, "utf8"));
      const ops = listOperations(doc);
      if (ops.length === 0) {
        return { exitCode: 1, stdout: "", stderr: "No OpenAPI operations found in spec.\n" };
      }
      const reqPath = getFlagValue(rest, "--path") ?? ops[0].path;
      const reqMethod = getFlagValue(rest, "--method") ?? ops[0].method;
      const reqStatus = getFlagValue(rest, "--status");
      const mock = generateEndpointMock(doc, reqPath, reqMethod, reqStatus);
      return { exitCode: 0, stdout: JSON.stringify(mock, null, 2) + "\n", stderr: "" };
    }
    if (command === "validate") {
      const specPath = rest.find((a) => !a.startsWith("--"));
      if (!specPath) {
        return { exitCode: 1, stdout: "", stderr: "Usage: specforge validate <spec>\n" };
      }
      const doc = parseSpec(await readFile(specPath, "utf8"));
      const kind = detectSpecKind(doc);
      const ops = listOperations(doc);
      const refs = /* @__PURE__ */ new Set();
      collectLocalRefs(doc, refs);
      const brokenRefs = [];
      for (const ref of refs) {
        if (!resolveRef(doc, ref)) brokenRefs.push(ref);
      }
      if (brokenRefs.length > 0) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: `INVALID (${kind}): ${brokenRefs.length} broken $ref(s):
` + brokenRefs.map((r) => `  - ${r}`).join("\n") + "\n"
        };
      }
      return {
        exitCode: 0,
        stdout: `VALID (${kind}) \u2014 ${ops.length} operation(s), ${refs.size} local $ref(s) resolved cleanly.
`,
        stderr: ""
      };
    }
    return {
      exitCode: 1,
      stdout: "",
      stderr: `Unknown command "${command}". Run "specforge --help" for usage.
`
    };
  } catch (err) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: (err instanceof Error ? err.message : String(err)) + "\n"
    };
  }
}
export {
  runCli
};
