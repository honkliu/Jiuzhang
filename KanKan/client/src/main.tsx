// /square is a standalone call page for guests; it loads none of the KanKan app.
if (/^\/square\/?$/.test(window.location.pathname)) void import('./square');
else void import('./appMain');
