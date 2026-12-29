/** The only function that talks to GitHub. It refuses every other host. */
export type HttpFunction = (url: string | URL, init?: RequestInit) => Promise<Response>;

export const GITHUB_API_URL = 'https://api.github.com';

export function pinnedGitHubHttp(apiUrl: string, send: HttpFunction = fetch): HttpFunction {
  const allowed = new URL(apiUrl);
  if (allowed.protocol !== 'https:') throw new Error('the GitHub API address must use https');
  return (url, init) => {
    const target = new URL(url);
    if (target.origin !== allowed.origin) {
      return Promise.reject(new Error(`refused a request to ${target.host}: only ${allowed.host} is allowed`));
    }
    // A redirect could carry the token to another host.
    return send(target, { ...init, redirect: 'error' });
  };
}
