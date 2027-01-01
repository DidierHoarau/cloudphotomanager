// Parses CORS_POLICY_ORIGIN into an explicit origin allowlist. Wildcards are
// dropped: credentialed CORS requests cannot use "*" and an open default would
// let any website call the API with the user's session cookie.
export function CorsPolicyOriginsParse(value: unknown): string[] {
  if (typeof value !== "string") {
    return [];
  }
  return value
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0 && origin !== "*");
}
