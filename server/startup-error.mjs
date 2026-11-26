const safeMessages = new Set([
  'Invalid port', 'Use a canonical public origin', 'Remote access requires HTTPS',
  'Remote access requires an HTTPS public origin', 'Invalid allowed LoBs', 'Invalid transfer journal',
  'Another host owns the demo writer lock', 'E2E runner or demo server is already active',
  'Demo access token must have at least 24 characters',
]);

export function startupError(error, stage) {
  const message = String(error.message);
  const safeSigner = /^(Set a valid|Invalid) LOB[123]_PRIVATE_KEY$|^LOB[123]_PRIVATE_KEY signer differs from LOB[123]_ADMIN$/;
  const detail = safeMessages.has(message) || safeSigner.test(message) ? message
    : ['EACCES', 'EPERM', 'ENOENT', 'EEXIST', 'TIMEOUT', 'NETWORK_ERROR', 'SERVER_ERROR'].includes(error.code) ? error.code
    : 'Check this step’s local configuration and connectivity';
  return `Demo startup failed at ${stage}: ${detail}. Credentials omitted.`;
}
