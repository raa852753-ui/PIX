// Minimal Worker for the static Pix Generator site: serve the uploaded assets.
// Payment links use an opaque path (/checkout/<token>), so those requests are
// served the checkout page and the token is read client-side from the URL.
const CHECKOUT_TOKEN = /^\/checkout\/[^/.]+$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (CHECKOUT_TOKEN.test(url.pathname)) {
      const page = new URL('/checkout/', url.origin);
      return env.ASSETS.fetch(new Request(page.toString(), request));
    }
    return env.ASSETS.fetch(request);
  }
};
