// CloudFront Function (cloudfront-js-2.0), viewer request, /api/* behavior (D72, D88).
// __STAGE_BASE__ is replaced at synth with /{stage}. Keep to ES5 syntax.
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri === '/api' || uri.indexOf('/api/') === 0) {
    var rest = uri.substring(4);
    request.uri = '__STAGE_BASE__' + (rest === '' ? '/' : rest);
  }
  return request;
}
