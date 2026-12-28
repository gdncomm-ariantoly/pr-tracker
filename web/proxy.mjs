/** Jenkins refuses cross-origin calls from a web page, so the server makes them. GET only, one host. */
export const JENKINS_ORIGIN = 'https://jenkins-build-ci-2.gdn-app.com'

/** @param {{url?: unknown, headers?: Record<string, string>}} request @param {typeof fetch} [fetchImpl] */
export async function jenkinsProxy(request, fetchImpl = fetch) {
  let url
  try {
    url = new URL(String(request?.url))
  } catch {
    url = null
  }
  if (url?.origin !== JENKINS_ORIGIN) throw Object.assign(new Error('only the CI Jenkins can be reached'), { status: 400 })
  const headers = Object.fromEntries(Object.entries(request.headers ?? {}).filter(([k]) => /^(?:authorization|accept)$/i.test(k)))
  // No redirects: the token must not follow one to another host.
  const response = await fetchImpl(url, { headers, redirect: 'manual' })
  return { status: response.status, body: await response.text() }
}
