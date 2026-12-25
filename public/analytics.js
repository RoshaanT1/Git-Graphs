// Counts page views with Vercel Web Analytics, which uses no cookies.
window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
if (!['localhost', '127.0.0.1'].includes(location.hostname)) {
  const script = document.createElement('script');
  script.src = '/_vercel/insights/script.js';
  document.head.append(script);
}
