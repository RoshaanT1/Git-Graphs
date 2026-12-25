// Counts page views with Vercel Web Analytics, which uses no cookies.
// Who was looked up is taken out of the address first, so only the kind of page is counted.
window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
window.va('beforeSend', (event) => {
  const url = new URL(event.url);
  url.pathname = url.pathname.replace(/^\/u\/[^/]+/, '/u/[username]').replace(/\/repo\/.*/, '/repo');
  url.searchParams.delete('with');
  return { ...event, url: url.href };
});
if (!['localhost', '127.0.0.1'].includes(location.hostname)) {
  const script = document.createElement('script');
  script.src = '/_vercel/insights/script.js';
  document.head.append(script);
}
