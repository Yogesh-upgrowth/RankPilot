/** Removes anything that looks like a credential before an error message is logged, stored or returned. */
export function redactSecrets(text: string): string {
  return text
    .replace(/\b(sk|pk|rk|key)-[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/(api[_-]?key|authorization|bearer|token|secret)\s*[:=]?\s*[A-Za-z0-9._-]{8,}/gi, '$1 [redacted]')
    .replace(/([?&](?:key|api_key|apikey|token)=)[^&\s]+/gi, '$1[redacted]');
}
