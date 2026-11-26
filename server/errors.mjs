export class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function check(condition, status, message) {
  if (!condition) throw new RequestError(status, message);
}
