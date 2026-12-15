import { ApiError } from './api';
import { downloadBlob } from './utils';

/** Downloads a file from an authenticated API endpoint (GET). Throws ApiError on failure. */
export async function downloadFromApi(url: string, fallbackName: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'same-origin', headers: { Accept: '*/*' } });
  } catch {
    throw new ApiError('Не удалось связаться с сервером.', 0, 'network');
  }
  if (!res.ok) {
    let message = `Не удалось скачать файл (HTTP ${res.status}).`;
    let code = `http_${res.status}`;
    try {
      const body = await res.json();
      if (body?.message) message = body.message;
      if (body?.error) code = body.error;
    } catch {
      /* not json */
    }
    throw new ApiError(message, res.status, code);
  }
  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  const filename = match?.[1] ?? fallbackName;
  downloadBlob(filename, blob);
  return filename;
}
