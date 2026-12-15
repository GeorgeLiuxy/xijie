// A negative capability of the signed free client. The same web bundle also
// serves existing channels. Never grant permissions based on a user agent.
export function isFreePlayRelease() {
  return typeof navigator !== 'undefined' &&
    /(?:^|\s)ElynearRelease\/free-v1(?:\s|$)/.test(navigator.userAgent)
}
