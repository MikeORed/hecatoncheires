/** `/api/{route}?{query}` to `{stagePath}{route}?{query}`. Null when the path is not under /api. */
export function mapApiPath(path: string, stagePath: string): string | null {
  if (!/^\/api(?=$|[/?])/.test(path)) return null;
  const base = stagePath.endsWith('/') ? stagePath.slice(0, -1) : stagePath;
  let rest = path.slice('/api'.length);
  if (rest === '' || rest.startsWith('?')) rest = `/${rest}`;
  return `${base}${rest}`;
}

const API_GATEWAY_URL = /^(https:\/\/[^/?#]+)(\/[^/?#]+\/)$/;

/** Splits `https://{id}.execute-api.{region}.amazonaws.com/{stage}/` into origin and stage path. */
export function splitApiGatewayUrl(url: string): { origin: string; stagePath: string } {
  const m = API_GATEWAY_URL.exec(url);
  if (m === null) {
    throw new Error('ApiGatewayUrl must look like https://host/{stage}/ with a trailing slash');
  }
  return { origin: m[1], stagePath: m[2] };
}
