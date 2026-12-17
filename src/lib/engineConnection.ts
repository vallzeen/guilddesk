export const ENGINE_STARTUP_GRACE_MS = 10_000;

// Retry hanya pembacaan: request perubahan tidak boleh terkirim dua kali.
export async function fetchEngineWithRetry(url: string, init?: RequestInit): Promise<Response> {
  if ((init?.method ?? 'GET').toUpperCase() !== 'GET') return fetch(url, init);
  const deadline = Date.now() + ENGINE_STARTUP_GRACE_MS;
  for (;;) {
    try {
      const timeout = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
      const response = await fetch(url, {
        ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
      });
      if (![502, 503, 504].includes(response.status) || Date.now() >= deadline) {
        if (!response.ok || response.status === 204 || response.status === 205) return response;
        // Selesaikan body di dalam retry; caller membaca salinan tanpa signal yang sudah kedaluwarsa.
        return new Response(await response.arrayBuffer(), {
          status: response.status, statusText: response.statusText, headers: response.headers,
        });
      }
      await response.body?.cancel();
    } catch (error) {
      if (init?.signal?.aborted || Date.now() >= deadline) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(500, Math.max(0, deadline - Date.now()))));
  }
}
