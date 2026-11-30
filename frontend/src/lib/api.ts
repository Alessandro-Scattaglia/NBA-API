import type { ApiEnvelope } from "./types";

function normalizeApiBaseUrl(value: string | undefined) {
  const trimmed = value?.trim().replace(/\/+$/, "") ?? "";

  if (!trimmed || trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }

  return `https://${trimmed}`;
}

const apiBaseUrl = normalizeApiBaseUrl(import.meta.env.VITE_API_BASE_URL);

async function readJsonSafely<T>(response: Response): Promise<T | null> {
  const raw = await response.text();

  if (!raw) {
    return null;
  }

  return JSON.parse(raw) as T;
}

function normalizePath(path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;

  if (typeof window === "undefined") {
    return normalizedPath;
  }

  return normalizedPath;
}

export async function apiGet<T>(path: string): Promise<ApiEnvelope<T>> {
  const finalPath = `${apiBaseUrl}${normalizePath(path)}`;
  let response: Response;

  try {
    response = await fetch(finalPath);
  } catch {
    throw new Error("Servizio NBA non raggiungibile. Controlla la connessione e riprova.");
  }

  if (!response.ok) {
    const fallbackMessage = `Errore API ${response.status}`;

    try {
      const payload = await readJsonSafely<{ error?: string }>(response);
      throw new Error(payload?.error ?? fallbackMessage);
    } catch (error) {
      if (error instanceof Error) {
        throw error;
      }

      throw new Error(fallbackMessage);
    }
  }

  const payload = await readJsonSafely<ApiEnvelope<T>>(response);

  if (!payload) {
    throw new Error("Risposta API vuota dal backend");
  }

  return payload;
}

export async function apiPost<T>(path: string): Promise<ApiEnvelope<T>> {
  const finalPath = `${apiBaseUrl}${normalizePath(path)}`;
  let response: Response;

  try {
    response = await fetch(finalPath, { method: "POST" });
  } catch {
    throw new Error("Servizio NBA non raggiungibile. Controlla la connessione e riprova.");
  }

  const payload = await readJsonSafely<ApiEnvelope<T> & { data?: { remainingSeconds?: number } }>(response);
  if (!response.ok) {
    const remaining = payload?.data?.remainingSeconds;
    throw new Error(remaining ? `Aggiornamento già eseguito. Riprova tra ${remaining} secondi.` : `Errore API ${response.status}`);
  }

  if (!payload) {
    throw new Error("Risposta API vuota dal backend");
  }

  return payload;
}
