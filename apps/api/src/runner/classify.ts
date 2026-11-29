/**
 * Heuristic: does a Hermes `result.error` text describe a failure of the provider or the transport (not of the agent)?
 * Used when the run exited non-zero but tokens were already used: such a trial would otherwise be scored as an agent
 * failure although the model never got a fair chance. The patterns are a best effort over error texts seen or expected
 * (HTTP 429/5xx from the provider, overload, dropped connections, timeouts talking to the provider); they will miss some
 * wordings and could in principle match an agent-caused error that merely mentions one of them.
 */
const PATTERNS: RegExp[] = [
  /\brate[ _-]?limit/i,
  /\btoo many requests\b/i,
  /\boverloaded\b/i,
  /\b(?:HTTP|status|status code|error code|code)\W{0,3}(?:429|5\d\d)\b/i,
  /\b(?:429|5\d\d)\s+(?:too many requests|internal server error|bad gateway|service unavailable|gateway time-?out|overloaded)/i,
  /\b(?:internal server error|bad gateway|service unavailable|gateway time-?out)\b/i,
  /\bconnection (?:reset|refused|aborted|closed|error)\b/i,
  /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE)\b/,
  /\b(?:read|connect|request|api|provider|network) time-?out\b/i,
  /\btime-?d? ?out (?:while )?(?:talking|connecting|waiting|reading|calling)\b/i,
  /\b(?:APIConnectionError|APITimeoutError|RemoteProtocolError|ReadTimeout|ConnectTimeout)\b/,
];

export function isProviderOrTransportFailure(text: string | null | undefined): boolean {
  return Boolean(text) && PATTERNS.some((p) => p.test(text as string));
}
