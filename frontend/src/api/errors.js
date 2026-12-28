/** Error with the HTTP status and the parsed JSON body (DRF sends field errors / {"problems": [...]}). */
export class ApiError extends Error {
  constructor(status, data) {
    super(typeof data === 'string' ? data : data?.detail || `Request failed (${status})`)
    this.status = status
    this.data = data
  }
}
