// iOS zooms the page when a text field under 16px gets focus. maximum-scale stops that, and iOS still
// lets people pinch to zoom. Android would block pinching, so only iOS (the one with touch-callout) gets it.
if (CSS.supports('-webkit-touch-callout', 'none')) {
  const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (viewport) viewport.content += ', maximum-scale=1';
}

// /square is a standalone call page for guests; it loads none of the KanKan app.
if (/^\/square\/?$/.test(window.location.pathname)) void import('./square');
else void import('./appMain');
