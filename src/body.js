const FORM_TYPE = 'application/x-www-form-urlencoded';

/** True when the request declares an `application/x-www-form-urlencoded` body. */
export function isFormBody(req) {
  const type = req.headers['content-type'];
  if (typeof type !== 'string') return false;
  return type.split(';')[0].trim().toLowerCase() === FORM_TYPE;
}

/**
 * Reads a body of at most `limit` bytes. Resolves with the string, or with
 * `{tooLarge: true}`, or with null when the request failed mid-stream.
 */
export function readBody(req, limit) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) return Promise.resolve({ tooLarge: true });
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      req.removeListener('data', onData);
      resolve(value);
    };
    function onData(chunk) {
      size += chunk.length;
      if (size > limit) {
        req.pause();
        finish({ tooLarge: true });
        return;
      }
      chunks.push(chunk);
    }
    req.on('data', onData);
    req.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => finish(null));
    req.on('close', () => finish(null));
  });
}
