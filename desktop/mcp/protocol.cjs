// MCP 2026-07-28의 요청별 metadata. legacy initialize 상태와 섞지 않는다.
// 기준: https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning
const MODERN_VERSIONS = ["2026-07-28"];
const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const BATCH_VERSIONS = new Set(["2025-03-26", "2024-11-05"]);
const VERSION = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
const CLIENT_INFO = "io.modelcontextprotocol/clientInfo";
const LOG_LEVEL = "io.modelcontextprotocol/logLevel";
const modernMethods = new Set(["server/discover", "subscriptions/listen"]);
const isObject = value => !!value && typeof value === "object" && !Array.isArray(value);
// 알려진 capability의 구조만 검증한다. 새 capability와 확장 object 내부 값은 그대로 수용한다.
const validClientCapabilities = capabilities => {
  if (!isObject(capabilities)) return false;
  for (const key of ["roots", "sampling", "elicitation", "experimental", "extensions"]) {
    if (capabilities[key] !== undefined && !isObject(capabilities[key])) return false;
  }
  for (const [key, fields] of [["sampling", ["context", "tools"]], ["elicitation", ["form", "url"]]]) {
    for (const field of fields) if (capabilities[key]?.[field] !== undefined && !isObject(capabilities[key][field])) return false;
  }
  for (const key of ["experimental", "extensions"]) {
    if (capabilities[key] !== undefined && !Object.values(capabilities[key]).every(isObject)) return false;
  }
  return true;
};
const progressTokenIsValid = value => value === undefined || typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
const hasModernMetadata = message => modernMethods.has(message?.method) || (isObject(message?.params?._meta)
  && [VERSION, CAPABILITIES, CLIENT_INFO, LOG_LEVEL].some(key => Object.hasOwn(message.params._meta, key)));
const requestProtocol = message => {
  if (!hasModernMetadata(message)) return { modern: false };
  const meta = message?.params?._meta;
  const invalid = () => ({ modern: true, error: { code: -32602, message: "Invalid per-request MCP metadata" } });
  if (!isObject(meta) || typeof meta[VERSION] !== "string" || !validClientCapabilities(meta[CAPABILITIES])
    || !progressTokenIsValid(meta.progressToken)) return invalid();
  const info = meta[CLIENT_INFO];
  if (info !== undefined && (!isObject(info) || typeof info.name !== "string" || typeof info.version !== "string")) return invalid();
  if (meta[LOG_LEVEL] !== undefined && !["debug", "info", "notice", "warning", "error", "critical", "alert", "emergency"].includes(meta[LOG_LEVEL])) return invalid();
  if (!MODERN_VERSIONS.includes(meta[VERSION])) return {
    modern: true, error: { code: -32022, message: "Unsupported protocol version", data: { supported: [...MODERN_VERSIONS], requested: meta[VERSION] } },
  };
  return { modern: true, version: meta[VERSION] };
};
const validSubscription = params => {
  if (!isObject(params?.notifications)) return false;
  const filter = params.notifications;
  for (const key of ["toolsListChanged", "promptsListChanged", "resourcesListChanged"]) {
    if (filter[key] !== undefined && typeof filter[key] !== "boolean") return false;
  }
  return filter.resourceSubscriptions === undefined || (Array.isArray(filter.resourceSubscriptions) && filter.resourceSubscriptions.every(value => typeof value === "string"));
};
module.exports = { MODERN_VERSIONS, LEGACY_VERSIONS, BATCH_VERSIONS, isObject, hasModernMetadata, requestProtocol, validSubscription };
