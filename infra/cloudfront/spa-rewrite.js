// CloudFront Function, viewer request, on the DEFAULT behavior.
// Paths without a file extension (/library/Series, /servers/abc, /login) are app
// routes: serve index.html and let the app route them. Files (/_app/…, /icons/…)
// pass through unchanged.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- CloudFront calls `handler` by name
function handler(event) {
	var request = event.request;
	var last = request.uri.split('/').pop();
	if (last.indexOf('.') === -1) request.uri = '/index.html';
	return request;
}
