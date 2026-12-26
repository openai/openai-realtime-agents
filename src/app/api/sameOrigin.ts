// Next.js can use the server's bind address in request.url. Keep the browser's
// Host (including its port) when checking the origin before a billable request.
export function isSameOrigin(request: Request) {
  const { protocol, host } = new URL(request.url);
  const expectedOrigin = `${protocol}//${request.headers.get('host') ?? host}`;
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  if (origin !== expectedOrigin || (site !== null && site !== 'same-origin')) return false;

  // A matching Host alone doesn't tell us which names should serve this demo.
  const url = URL.parse(origin);
  if (url?.origin !== origin) return false;
  const configured = process.env.DEMO_ORIGIN;
  return configured
    ? origin === configured
    : ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}
