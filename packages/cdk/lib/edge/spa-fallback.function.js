// CloudFront Function (cloudfront-js-2.0), viewer request, default behavior (D84).
// A path whose last segment has no '.' is served /index.html. Keep to ES5 syntax.
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  var last = uri.substring(uri.lastIndexOf('/') + 1);
  if (last.indexOf('.') === -1) {
    request.uri = '/index.html';
  }
  return request;
}
