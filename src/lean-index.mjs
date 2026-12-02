import { awaitWithCancellation } from './connection.mjs';

export async function waitForLeanIndex(
  lease,
  request,
  signal,
  stale,
  waitForStartup = false,
) {
  await awaitWithCancellation(
    Promise.all(lease.indexDocuments.map(({ pending }) => pending)),
    signal,
  );
  if (!lease.current() || !lease.synchronized()) throw new Error(stale);
  const targets = lease.indexDocuments.map(({ uri, version }) => ({
    uri,
    version,
  }));
  if (!targets.length && waitForStartup) targets.push({});
  const settle = new AbortController();
  const running = AbortSignal.any([signal, settle.signal]);
  try {
    await Promise.all(
      targets.map(async (target) => {
        for (;;) {
          running.throwIfAborted();
          if (!lease.current()) throw new Error(stale);
          const attempt = AbortSignal.timeout(1_000);
          try {
            await request(
              lease,
              '$/lean/waitForILeans',
              target,
              AbortSignal.any([running, attempt]),
            );
            return;
          } catch (error) {
            if (error !== attempt.reason || running.aborted) throw error;
          }
        }
      }),
    );
  } finally {
    settle.abort();
  }
}
