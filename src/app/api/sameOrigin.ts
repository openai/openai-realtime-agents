// Next.js can use the server's bind address in request.url. Keep the browser's
// Host (including its port) when checking the origin before a billable request.
export function isSameOrigin(request: Request) {
  const { protocol, host } = new URL(request.url);
  const expectedOrigin = `${protocol}//${request.headers.get('host') ?? host}`;
  const site = request.headers.get('sec-fetch-site');
  return (
    request.headers.get('origin') === expectedOrigin && (site === null || site === 'same-origin')
  );
}
