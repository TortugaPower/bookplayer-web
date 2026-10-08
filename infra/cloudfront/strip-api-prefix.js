// CloudFront Function, viewer request, on the /api/* behavior.
// The app calls /api/v1/…; the BookPlayer API serves /v1/….
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- CloudFront calls `handler` by name
function handler(event) {
	var request = event.request;
	request.uri = request.uri.replace(/^\/api(?=\/)/, '');
	return request;
}
