// CloudFront Function (JavaScript runtime 2.0) on viewer responses for the widget frame.
// Sets the frame's Content-Security-Policy, with a `frame-ancestors` that lists the allowed
// origins of the site key in the frame's URL, or 'none' for an unknown or repeated key
// (ADR 0005). The stack prepends two globals generated from `infra/lib/sites.ts`:
// - `frameAncestors`: site key to its allowed origins, separated by spaces
// - `framePolicy`: the rest of the policy

// The loader's name for the parameter; see `frameParameters` in widget/src/embed/embed-messages.ts.
var siteKeyParameter = 'siteKey';

function allowedAncestors(querystring) {
  var entry = querystring[siteKeyParameter];
  if (!entry || (entry.multiValue && entry.multiValue.length > 1)) {
    return "'none'";
  }
  var siteKey = entry.value;
  return Object.prototype.hasOwnProperty.call(frameAncestors, siteKey)
    ? frameAncestors[siteKey]
    : "'none'";
}

function handler(event) {
  var response = event.response;
  response.headers['content-security-policy'] = {
    value: framePolicy + '; frame-ancestors ' + allowedAncestors(event.request.querystring),
  };
  return response;
}
